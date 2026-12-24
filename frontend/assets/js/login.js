const API_BASE = "http://localhost:8080/api";
const form = document.getElementById("loginForm");
const alertBox = document.getElementById("alert");
const submitButton = document.getElementById("submitButton");
function showMessage(message, type="danger") {
  alertBox.className = `alert alert-${type}`;
  alertBox.textContent = message;
}
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  submitButton.disabled = true;
  submitButton.textContent = "Signing in...";
  alertBox.className = "alert d-none";
  try {
    const response = await fetch(`${API_BASE}/auth/login`, {
      method:"POST", credentials:"include",
      headers:{"Content-Type":"application/x-www-form-urlencoded;charset=UTF-8"},
      body:new URLSearchParams(new FormData(form)).toString()
    });
    const result = await response.json();
    if (!response.ok || !result.success) { showMessage(result.message || "Unable to sign in."); return; }
    const meResponse = await fetch(`${API_BASE}/auth/me`, {credentials:"include"});
    const me = await meResponse.json();
    if (!meResponse.ok || !me.success) { showMessage("Signed in, but session verification failed."); return; }
    if (me.user.mustChangePassword) { location.href="password-change.html"; return; }
    const destinations = {
      super_admin:"super-admin.html", restaurant_admin:"dashboard.html",
      cashier:"cashier.html", kitchen_staff:"kitchen.html"
    };
    location.href = destinations[me.user.role] || "dashboard.html";
  } catch(error) {
    console.error(error);
    showMessage("Cannot reach DiningOS API. Make sure the Java backend is running.");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Sign in";
  }
});
