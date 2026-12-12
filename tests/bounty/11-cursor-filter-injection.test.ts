import { describe, expect, it } from "vitest";
import { decodeCursor } from "@/lib/services/agentApi";

describe("BB-11 pagination cursor", () => {
  it("rejects a cursor whose timestamp carries PostgREST filter syntax", () => {
    // Date.parse() ignores text in parentheses, so this "timestamp" passes the current check and is then
    // pasted into `.or(created_at.lt."<here>",...)`, where the quote closes the value and adds a filter.
    const payload = `2020-01-01 (",asker_user_id.is.null,title.neq.")|00000000-0000-4000-8000-000000000001`;
    const cursor = Buffer.from(payload).toString("base64url");
    expect(decodeCursor(cursor)).toBeNull();
  });
});
