const monitors = {
  canary: {
    label: "canary-down",
    color: "b60205",
    title: "Production canary needs attention",
    status: {
      failure: "The latest production canary did not complete successfully. Check the workflow for configuration or service errors.",
      success: "The production smoke checks recovered.",
    },
  },
  zap: {
    label: "security-scan",
    color: "d93f0b",
    title: "Production passive scan needs triage",
    status: {
      findings: "The latest passive scan flagged results for private review. Keep technical findings in the private disclosure channel.",
    },
  },
};

const [monitorName, outcome] = process.argv.slice(2);
const monitor = Object.hasOwn(monitors, monitorName) ? monitors[monitorName] : undefined;
const message = monitor && Object.hasOwn(monitor.status, outcome) ? monitor.status[outcome] : undefined;
const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_TOKEN } = process.env;
if (!message || !GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_RUN_ID || !GITHUB_SERVER_URL || !GITHUB_TOKEN) {
  throw new Error("Run this script from a configured monitoring workflow.");
}

function request(path, method = "GET", body) {
  return fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
}

function check(response) {
  if (!response.ok) throw new Error(`GitHub issue API returned HTTP ${response.status}.`);
  return response;
}

async function monitorIssue(marker) {
  for (let page = 1; ; page += 1) {
    const response = check(await request(`/issues?state=all&labels=${monitor.label}&per_page=100&page=${page}`));
    const issues = await response.json();
    const issue = issues.find((item) =>
      !item.pull_request && item.user?.login === "github-actions[bot]" && item.body?.includes(marker)
    );
    if (issue) return issue;
    if (issues.length < 100) return undefined;
  }
}

const marker = `<!-- project-lucy-monitor:${monitor.label} -->`;
const run = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
const body = `${marker}\n${message}\n\n[Latest workflow run](${run})`;
const issue = await monitorIssue(marker);

if (outcome === "success") {
  if (issue?.state === "open") {
    check(await request(`/issues/${issue.number}`, "PATCH", { body, state: "closed", state_reason: "completed" }));
  }
} else if (issue) {
  check(await request(`/issues/${issue.number}`, "PATCH", { body, state: "open" }));
} else {
  const label = await request(`/labels/${monitor.label}`);
  if (label.status === 404) {
    check(await request("/labels", "POST", { name: monitor.label, color: monitor.color }));
  } else {
    check(label);
  }
  check(await request("/issues", "POST", { title: monitor.title, body, labels: [monitor.label] }));
}
