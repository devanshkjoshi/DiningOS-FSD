(function () {
  "use strict";
  const form = document.getElementById("loginForm");
  const alertBox = document.getElementById("alert");
  const submitButton = document.getElementById("submitButton");
  const authApi = window.DiningOSRealRepositories.auth;

  function showMessage(message, type = "danger") {
    alertBox.className = `alert alert-${type}`;
    alertBox.textContent = message;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submitButton.disabled = true;
    submitButton.textContent = "Signing in...";
    alertBox.className = "alert d-none";
    try {
      const payload = Object.fromEntries(new FormData(form).entries());
      const result = await authApi.login(payload);
      if (!result.success) {
        showMessage(result.message || "Unable to sign in.");
        return;
      }
      const me = await authApi.me({ skipAuthRedirect: true });
      if (!me.success || !me.authenticated) {
        showMessage("Signed in, but session verification failed.");
        return;
      }
      if (me.user.mustChangePassword) {
        location.href = "password-change.html";
        return;
      }
      const destinations = {
        super_admin: "super-admin.html",
        restaurant_admin: "dashboard.html",
        cashier: "pos.html",
        waiter: "waiter.html",
        kitchen_staff: "kitchen.html"
      };
      location.href = destinations[me.user.role] || "dashboard.html";
    } catch (error) {
      if (error.status === 401) {
        showMessage(error.message || "Invalid email or password.");
      } else {
        showMessage(error.message || "Cannot reach DiningOS API. Make sure the backend is running.");
      }
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = "Sign in";
    }
  });
})();
