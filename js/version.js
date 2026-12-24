/**
 * The small version label at the top right. The deploy writes the number into
 * the page and into version.json. When the two differ, this tab or the
 * browser cache is behind and the label becomes a reload button.
 */
const label = document.getElementById("version");
const current = label.textContent.trim();

async function check() {
  if (current === "dev" || document.hidden) return;
  try {
    const response = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) return;
    const { version } = await response.json();
    if (!version || version === current) return;
    label.textContent = `${current} · ${version} laden`;
    label.disabled = false;
    label.classList.add("is-old");
  } catch {
    /* offline: try again next time */
  }
}

label.addEventListener("click", () => window.location.reload());
document.addEventListener("visibilitychange", check);
setInterval(check, 5 * 60 * 1000);
check();
