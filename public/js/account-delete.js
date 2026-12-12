// Settings: permanently delete the merchant account after re-entering the password.
(function () {
  const form = document.getElementById("deleteAccountForm");
  if (!form) return;
  const password = document.getElementById("deletePassword");
  const confirmInput = document.getElementById("deleteConfirm");
  const button = document.getElementById("deleteAccountBtn");
  const status = document.getElementById("deleteAccountStatus");

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.className = "";
    if (!password.value) { status.textContent = "Enter your password."; password.focus(); return; }
    if (confirmInput.value.trim() !== "DELETE") { status.textContent = "Type DELETE in capitals to confirm."; confirmInput.focus(); return; }
    button.disabled = true;
    status.textContent = "Deleting your account…";
    try {
      await apiRequest("/api/merchants/account", {
        method: "DELETE",
        body: JSON.stringify({ password: password.value, confirm: "DELETE" })
      });
      localStorage.removeItem("merchantToken");
      localStorage.removeItem("merchantData");
      status.textContent = "Your account and all its data have been deleted.";
      setTimeout(() => window.location.replace("./index.html"), 1500);
    } catch (error) {
      status.textContent = error.message || "Your account couldn't be deleted. Please try again.";
      status.className = "message error";
      button.disabled = false;
    }
  });
})();
