const $ = (id) => document.getElementById(id);
const key = new URLSearchParams(location.hash.slice(1)).get("key") || "";
history.replaceState(null, "", "/"); // Never leave the launch secret in history or referrers.
let installPlan;
let routePlan;
let wasConnected = false;
let formVersion = 0;
let previewVersion = -1;
const split = (value) => value.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);

async function api(path, body) {
  const response = await fetch(`/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "X-Emailflare-Key": key, ...(body !== undefined && { "Content-Type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    cache: "no-store", redirect: "error",
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The setup request failed.");
  return data;
}
function showError(error) {
  $("error").textContent = error.message;
  $("error").hidden = false;
  $("error").scrollIntoView({ behavior: "smooth", block: "center" });
}
function clearError() { $("error").hidden = true; }
function action(id, fn, event = "click") {
  $(id).addEventListener(event, async (e) => {
    e.preventDefault();
    clearError();
    const button = e.currentTarget.tagName === "BUTTON" ? e.currentTarget : e.currentTarget.querySelector("button");
    if (button) button.disabled = true;
    try { await fn(e); } catch (error) { showError(error); }
    finally { if (button) button.disabled = false; }
  });
}
function setManual() { $("manual-access").hidden = $("accessMode").value === "create"; }
$("accessMode").addEventListener("change", setManual);
$("settings").addEventListener("input", () => {
  formVersion++;
  installPlan = undefined;
  $("preview-card").hidden = true;
});

action("oauth", async () => { await api("auth/oauth", {}); await refresh(); });
action("resume", async () => { await api("auth/resume", {}); await refresh(); });
action("token-form", async () => {
  const token = $("token").value;
  $("token").value = "";
  await api("auth/token", { token });
  await refresh();
}, "submit");
action("disconnect", async () => { await api("auth/clear", {}); await refresh(); });
action("accounts", async () => {
  const data = await api("accounts", {});
  $("account-list").replaceChildren();
  for (const account of data.accounts) {
    const button = document.createElement("button");
    button.className = "secondary";
    button.type = "button";
    button.textContent = account.name;
    button.addEventListener("click", () => {
      $("accountId").value = account.id;
      $("accountId").dispatchEvent(new Event("input", { bubbles: true }));
    });
    $("account-list").append(button);
  }
});
action("saved", async () => {
  const data = await api("saved", {});
  $("saved-list").replaceChildren();
  if (!data.saved.length) $("saved-list").textContent = "No installer-created instances saved on this computer.";
  for (const item of data.saved) {
    const button = document.createElement("button");
    button.className = "secondary";
    button.textContent = `${item.settings.name} (${item.deployed ? "deployed" : "unfinished"})`;
    button.addEventListener("click", () => {
      for (const [name, value] of Object.entries(item.settings)) if ($(name)) $(name).value = Array.isArray(value) ? value.join("\n") : value;
      $("mail-instance").value = item.settings.name;
      formVersion++;
      installPlan = undefined;
      $("preview-card").hidden = true;
      setManual();
    });
    $("saved-list").append(button);
  }
});
action("settings", async () => {
  const version = formVersion;
  const settings = Object.fromEntries(new FormData($("settings")));
  const preview = await api("plan", settings);
  if (version !== formVersion) throw new Error("Settings changed while the preview loaded. Preview again.");
  installPlan = preview;
  previewVersion = version;
  $("preview").replaceChildren();
  const heading = document.createElement("h3");
  heading.textContent = `${preview.name} → https://${preview.hostname}`;
  $("preview").append(heading);
  const list = document.createElement("ul");
  for (const text of [...preview.resources, ...preview.warnings, `Confirm with: INSTALL ${preview.name}`]) {
    const li = document.createElement("li");
    li.textContent = text;
    list.append(li);
  }
  $("preview").append(list);
  $("preview-card").hidden = false;
  $("preview-card").scrollIntoView({ behavior: "smooth" });
}, "submit");
action("install", async () => {
  if (!installPlan || previewVersion !== formVersion) throw new Error("Preview the current settings first.");
  await api("install", { planId: installPlan.id, confirmation: $("install-confirm").value, accessConfirmed: $("accessConfirmed").checked });
  $("mail-instance").value = installPlan.name;
  installPlan = undefined;
  await refresh();
});
action("route-preview", async () => {
  routePlan = await api("routes/preview", {
    name: $("mail-instance").value.trim(), addresses: split($("route-addresses").value),
    ownerLoginTested: $("ownerLoginTested").checked,
  });
  $("route-result").textContent = JSON.stringify(routePlan, null, 2);
  $("route-review").hidden = false;
});
for (const id of ["mail-instance", "route-addresses", "ownerLoginTested"]) $(id).addEventListener("input", () => {
  routePlan = undefined;
  $("route-review").hidden = true;
});
action("route-apply", async () => {
  if (!routePlan) throw new Error("Preview the selected receiving routes first.");
  await api("routes/apply", {
    planId: routePlan.id, confirmation: $("route-confirm").value,
    ownerLoginTested: $("ownerLoginTested").checked,
  });
  routePlan = undefined;
  $("route-review").hidden = true;
  await refresh();
});
action("enable-sending", async () => {
  await api("sending/enable", {
    name: $("mail-instance").value.trim(), confirmation: $("sending-confirm").value,
    permittedUseConfirmed: $("permittedUse").checked,
  });
  await refresh();
});
action("stop", async () => {
  await api("shutdown", {});
  document.body.replaceChildren();
  const message = document.createElement("p");
  message.textContent = "Installer stopped. In-memory credentials forgotten. Your deployed mailbox continues running on Cloudflare.";
  document.body.append(message);
  clearTimeout(timer);
});

let timer;
async function refresh() {
  const state = await api("state");
  $("auth-state").textContent = state.authenticated ? `Connected with ${state.authMode === "oauth" ? "isolated Wrangler OAuth" : "an in-memory API token"}.` : "Not connected.";
  $("oauth-status").textContent = state.oauth.status === "waiting" ? "Waiting for Cloudflare approval. Use the link below when it appears." : state.oauth.error || "";
  const link = $("oauth-link");
  link.hidden = !state.oauth.url;
  if (state.oauth.url) link.href = state.oauth.url;
  const busy = state.job.status === "running" || state.oauth.status === "waiting";
  for (const id of ["oauth", "resume", "disconnect", "install", "route-apply", "enable-sending"]) $(id).disabled = busy;
  if (state.job.status !== "idle") {
    $("progress-card").hidden = false;
    $("job-heading").textContent = state.job.status === "running" ? "Working…" : state.job.status === "complete" ? "Complete" : "Operation failed. Review the details before retrying.";
    $("steps").replaceChildren();
    for (const text of state.job.steps) { const li = document.createElement("li"); li.textContent = text; $("steps").append(li); }
    $("result").textContent = state.job.error || (state.job.result ? JSON.stringify(state.job.result, null, 2) : "Credentials and raw Cloudflare output are not logged.");
  }
  if (!wasConnected && state.authenticated) $("configure-heading").scrollIntoView({ behavior: "smooth", block: "start" });
  wasConnected = state.authenticated;
}
if (!key) showError(new Error("Open the full private launch URL printed by npm run setup. Reloading after the key was cleared requires that URL again."));
else {
  const tick = async () => {
    try { await refresh(); } catch (error) { showError(error); return; }
    timer = setTimeout(tick, 1500);
  };
  void tick();
}
