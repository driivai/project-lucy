// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AskBox } from "@/components/AskBox";
import { VOICE_HINT, VOICE_NOTICE, VOICE_NOTICE_KEY } from "@/lib/voice";

// The mic in the ask form: hidden where it can't work, a notice before the first recording, a
// real toggle button (aria-pressed, keyboard), timer and level while recording, a 60-second cap,
// a clear message when the microphone is blocked, and a transcript inserted at the cursor that
// is never submitted.

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }) }));

const track = { stop: vi.fn() };
let getUserMedia: ReturnType<typeof vi.fn>;
let recorders: FakeRecorder[];

class FakeRecorder {
  static isTypeSupported = (t: string) => t.startsWith("audio/webm");
  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_stream: unknown, opts: { mimeType: string }) {
    this.mimeType = opts.mimeType;
    recorders.push(this);
  }
  start = vi.fn(() => {
    this.state = "recording";
  });
  stop = vi.fn(() => {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3])], { type: this.mimeType }) });
    this.onstop?.();
  });
}

function mockMotion() {
  vi.stubGlobal("matchMedia", vi.fn((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener: () => {}, removeEventListener: () => {} })));
}

function supportVoice() {
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }));
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  recorders = [];
  mockMotion();
  window.localStorage.clear();
  fetchMock = vi.fn(async () => Response.json({ text: "there" }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

const bodyMic = () => screen.queryByRole("button", { name: "Dictate the full question" });
const titleMic = () => screen.queryByRole("button", { name: "Dictate the title" });
const openDetails = () => fireEvent.click(screen.getByRole("button", { name: "+ Add details" }));
const body = () => screen.getByLabelText("Full question (optional)") as HTMLTextAreaElement;

describe("voice input: availability", () => {
  it("is hidden when MediaRecorder or getUserMedia isn't available", () => {
    render(<AskBox voiceInput />);
    openDetails();
    expect(bodyMic()).toBeNull();
    expect(titleMic()).toBeNull();
    cleanup();

    vi.stubGlobal("MediaRecorder", FakeRecorder); // recorder but no getUserMedia
    render(<AskBox voiceInput />);
    openDetails();
    expect(bodyMic()).toBeNull();
  });

  it("is hidden when the browser can't record a format we accept", () => {
    supportVoice();
    vi.stubGlobal("MediaRecorder", Object.assign(class {}, { isTypeSupported: () => false }));
    render(<AskBox voiceInput />);
    openDetails();
    expect(bodyMic()).toBeNull();
  });

  it("is hidden when the server can't transcribe (voiceInput off), and while asking is paused", () => {
    supportVoice();
    render(<AskBox />);
    openDetails();
    expect(bodyMic()).toBeNull();
    cleanup();
    render(<AskBox voiceInput pausedMessage="Asking is paused." />);
    expect(screen.queryByRole("button", { name: /Dictate/ })).toBeNull();
  });

  it("shows a mic in the full question field, and one by the title on mobile only", () => {
    supportVoice();
    render(<AskBox voiceInput />);
    expect(titleMic()).not.toBeNull();
    expect(titleMic()!.closest(".sm\\:hidden")).not.toBeNull();
    openDetails();
    expect(bodyMic()).not.toBeNull();
    expect(bodyMic()!.closest(".sm\\:hidden")).toBeNull();
  });
});

describe("voice input: accessibility", () => {
  it("is a real toggle button: labelled, type=button, aria-pressed, keyboard operable", async () => {
    supportVoice();
    window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    const user = userEvent.setup();
    render(<AskBox voiceInput />);
    openDetails();
    // Let "Add details" move focus to the textarea first (it does so on the next frame).
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
    const mic = bodyMic()!;
    expect(mic.tagName).toBe("BUTTON");
    expect(mic.getAttribute("type")).toBe("button");
    expect(mic.getAttribute("aria-pressed")).toBe("false");
    mic.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(mic.getAttribute("aria-pressed")).toBe("true"));
    expect(mic.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(mic.getAttribute("aria-describedby")!)!.textContent).toContain("0:00 / 1:00");
    await user.keyboard(" ");
    await waitFor(() => expect(screen.getByTestId("voice-live").textContent).toMatch(/Transcript inserted into the full question/));
    expect(mic.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("voice-live").getAttribute("aria-live")).toBe("polite");
  });

  it("Escape discards the recording without sending it", async () => {
    supportVoice();
    window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    render(<AskBox voiceInput />);
    openDetails();
    fireEvent.click(bodyMic()!);
    await waitFor(() => expect(bodyMic()!.getAttribute("aria-pressed")).toBe("true"));
    fireEvent.keyDown(bodyMic()!, { key: "Escape" });
    await waitFor(() => expect(bodyMic()!.getAttribute("aria-pressed")).toBe("false"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });
});

describe("voice input: notice, permission and limits", () => {
  it("shows the one-line notice before the first recording, and not again", async () => {
    supportVoice();
    render(<AskBox voiceInput />);
    openDetails();
    fireEvent.click(bodyMic()!);
    const notice = screen.getByTestId("voice-notice-body");
    expect(notice.textContent).toContain(VOICE_NOTICE);
    expect(getUserMedia).not.toHaveBeenCalled(); // nothing recorded yet
    expect(document.activeElement?.textContent).toBe("Start recording");
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    expect(window.localStorage.getItem(VOICE_NOTICE_KEY)).toBe("1");
    fireEvent.click(bodyMic()!); // stop
    await waitFor(() => expect((bodyMic() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(bodyMic()!); // second recording starts straight away
    expect(screen.queryByTestId("voice-notice-body")).toBeNull();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
  });

  it("'Not now' closes the notice without touching the microphone", () => {
    supportVoice();
    render(<AskBox voiceInput />);
    openDetails();
    fireEvent.click(bodyMic()!);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByTestId("voice-notice-body")).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("explains a denied microphone permission clearly", async () => {
    supportVoice();
    window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    getUserMedia.mockRejectedValueOnce(new DOMException("Permission denied", "NotAllowedError"));
    render(<AskBox voiceInput />);
    openDetails();
    fireEvent.click(bodyMic()!);
    const alert = await screen.findByTestId("voice-error-body");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toMatch(/Microphone access is blocked/);
    expect(bodyMic()!.getAttribute("aria-pressed")).toBe("false");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops by itself at 60 seconds, showing the timer and level meter meanwhile", async () => {
    supportVoice();
    window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    render(<AskBox voiceInput />);
    openDetails();
    fireEvent.click(bodyMic()!);
    await waitFor(() => expect(recorders[0]?.state).toBe("recording"));
    expect(screen.getByTestId("voice-level")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(12_000));
    expect(screen.getByTestId("voice-timer-body").textContent).toContain("0:12 / 1:00");
    expect(recorders[0]!.stop).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(48_500));
    expect(recorders[0]!.stop).toHaveBeenCalled();
    vi.useRealTimers();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  });
});

describe("voice input: the transcript", () => {
  it("is inserted at the cursor, never submitted, and followed by the dictation hint", async () => {
    supportVoice();
    window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    const onSubmit = vi.fn((e: Event) => e.preventDefault());
    render(<AskBox voiceInput />);
    document.querySelector("form")!.addEventListener("submit", onSubmit);
    openDetails();
    const field = body();
    fireEvent.change(field, { target: { value: "Hello world" } });
    field.focus();
    field.setSelectionRange(5, 5);
    expect(screen.queryByTestId("voice-hint-body")).toBeNull();

    fireEvent.click(bodyMic()!);
    await waitFor(() => expect(recorders[0]?.state).toBe("recording"));
    fireEvent.click(bodyMic()!);
    await waitFor(() => expect(field.value).toBe("Hello there world"));

    // Sent to the transcription route only, as raw audio with its type.
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/transcribe");
    expect((init as RequestInit).method).toBe("POST");
    expect(new Headers((init as RequestInit).headers).get("content-type")).toBe("audio/webm;codecs=opus");
    expect((init as RequestInit).body).toBeInstanceOf(Blob);
    // Never posted: no /api/questions call, no submit event.
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/questions"))).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByText(/landing/)).toBeNull();

    expect(screen.getByTestId("voice-hint-body").textContent).toBe(VOICE_HINT);
    expect(field.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(field.getAttribute("aria-describedby")!.split(" ").pop()!)!.textContent).toContain(VOICE_HINT);
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.selectionStart).toBe("Hello there".length);
  });

  it("appends to the title (mobile) and points the title at the hint", async () => {
    supportVoice();
    window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    fetchMock.mockImplementation(async () => Response.json({ text: "Why is my bread flat?" }));
    render(<AskBox voiceInput />);
    fireEvent.click(titleMic()!);
    await waitFor(() => expect(recorders[0]?.state).toBe("recording"));
    fireEvent.click(titleMic()!);
    const title = screen.getByLabelText("Short question title") as HTMLInputElement;
    await waitFor(() => expect(title.value).toBe("Why is my bread flat?"));
    const hint = screen.getByTestId("voice-hint-title");
    expect(hint.textContent).toBe(VOICE_HINT);
    expect(title.getAttribute("aria-describedby")).toContain(hint.id);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("shows the server's message when transcription fails, and keeps the field as it was", async () => {
    supportVoice();
    window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    fetchMock.mockImplementation(async () => Response.json({ error: { code: "rate_limited", message: "You've used voice input a lot recently." } }, { status: 429 }));
    render(<AskBox voiceInput />);
    openDetails();
    fireEvent.change(body(), { target: { value: "draft" } });
    fireEvent.click(bodyMic()!);
    await waitFor(() => expect(recorders[0]?.state).toBe("recording"));
    fireEvent.click(bodyMic()!);
    const alert = await screen.findByTestId("voice-error-body");
    expect(alert.textContent).toContain("You've used voice input a lot recently.");
    expect(body().value).toBe("draft");
  });

  it("when the server asks for the human check again, retries the same clip once", async () => {
    supportVoice();
    window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    fetchMock
      .mockImplementationOnce(async () => Response.json({ error: { code: "turnstile_required", message: "Please complete the quick human check." } }, { status: 403 }))
      .mockImplementationOnce(async () => Response.json({ text: "after the check" }));
    render(<AskBox voiceInput />);
    openDetails();
    fireEvent.click(bodyMic()!);
    await waitFor(() => expect(recorders[0]?.state).toBe("recording"));
    fireEvent.click(bodyMic()!);
    await waitFor(() => expect(body().value).toBe("after the check"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![1].body).toBe(fetchMock.mock.calls[0]![1].body);
    expect(screen.queryByTestId("voice-error-body")).toBeNull();
  });
});
