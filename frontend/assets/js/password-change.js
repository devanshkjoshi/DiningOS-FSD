(function () {
  "use strict";
  const form = document.getElementById("passwordForm");
  const alertBox = document.getElementById("alert");
  const submitButton = document.getElementById("submitButton");
  const authApi = window.DiningOSRealRepositories.auth;
  let userRole = "restaurant_admin";

  function showMessage(message, type = "danger") {
    alertBox.className = `alert alert-${type}`;
    alertBox.textContent = message;
  }

  function routeForRole(role) {
    return {
      super_admin: "super-admin.html",
      restaurant_admin: "dashboard.html",
      cashier: "pos.html",
      kitchen_staff: "kitchen.html"
    }[role] || "dashboard.html";
  }

  async function checkSession() {
    const d = await authApi.me({ skipAuthRedirect: true });
    if (!d.success || !d.authenticated) {
      location.href = "login.html";
      return;
    }
    userRole = d.user.role;
    if (!d.user.mustChangePassword) {
      location.href = routeForRole(userRole);
    }
  }

  checkSession().catch(() => { location.href = "login.html"; });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const currentPassword = document.getElementById("currentPassword").value;
    const newPassword = document.getElementById("newPassword").value;
    const confirmPassword = document.getElementById("confirmPassword").value;
    if (newPassword.length < 12) return showMessage("New password must contain at least 12 characters.");
    if (newPassword !== confirmPassword) return showMessage("New passwords do not match.");
    submitButton.disabled = true;
    try {
      const d = await authApi.changePassword({ currentPassword, newPassword });
      if (!d.success) return showMessage(d.message || "Unable to change password.");
      showMessage("Password changed successfully. Redirecting...", "success");
      setTimeout(() => { location.href = routeForRole(userRole); }, 700);
    } catch (e) {
      showMessage(e.message || "Cannot reach DiningOS API.");
    } finally {
      submitButton.disabled = false;
    }
  });

  document.getElementById("logoutButton").addEventListener("click", async () => {
    try { await authApi.logout(); }
    finally { location.href = "login.html"; }
  });
})();
