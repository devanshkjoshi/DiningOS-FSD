const API_BASE = "http://localhost:8080/api";
const form = document.getElementById("passwordForm");
const alertBox = document.getElementById("alert");
const submitButton = document.getElementById("submitButton");
function showMessage(message, type="danger") {
  alertBox.className = `alert alert-${type}`;
  alertBox.textContent = message;
}
async function checkSession() {
  const r = await fetch(`${API_BASE}/auth/me`, {credentials:"include"});
  if (!r.ok) { location.href="login.html"; return; }
  const d = await r.json();
  if (!d.success) { location.href="login.html"; return; }
  if (!d.user.mustChangePassword) {
    location.href = d.user.role === "super_admin" ? "super-admin.html" : "dashboard.html";
  }
}
checkSession().catch(() => location.href="login.html");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const currentPassword = document.getElementById("currentPassword").value;
  const newPassword = document.getElementById("newPassword").value;
  const confirmPassword = document.getElementById("confirmPassword").value;
  if (newPassword.length < 12) return showMessage("New password must contain at least 12 characters.");
  if (newPassword !== confirmPassword) return showMessage("New passwords do not match.");
  submitButton.disabled = true;
  try {
    const r = await fetch(`${API_BASE}/auth/change-password`, {
      method:"POST", credentials:"include",
      headers:{"Content-Type":"application/x-www-form-urlencoded;charset=UTF-8"},
      body:new URLSearchParams({currentPassword,newPassword}).toString()
    });
    const d = await r.json();
    if (!r.ok || !d.success) return showMessage(d.message || "Unable to change password.");
    showMessage("Password changed successfully. Redirecting...", "success");
    setTimeout(() => location.href="dashboard.html", 700);
  } catch(e) { showMessage("Cannot reach DiningOS API."); }
  finally { submitButton.disabled = false; }
});
document.getElementById("logoutButton").addEventListener("click", async () => {
  await fetch(`${API_BASE}/auth/logout`, {method:"POST",credentials:"include"});
  location.href="login.html";
});
