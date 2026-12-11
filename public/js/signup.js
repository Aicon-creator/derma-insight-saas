const signupForm = document.getElementById("signupForm");
const signupBtn = document.getElementById("signupBtn");
const signupMessage = document.getElementById("signupMessage");

function showMessage(message, type) {
  signupMessage.textContent = message;
  signupMessage.className = `message ${type}`;
}

signupForm.addEventListener("submit", async function (event) {
  event.preventDefault();

  const businessName = document
    .getElementById("businessName")
    .value
    .trim();

  const ownerName = document
    .getElementById("ownerName")
    .value
    .trim();

  const email = document
    .getElementById("email")
    .value
    .trim()
    .toLowerCase();

  const platformType =
    document.getElementById("platformType").value;

  const password =
    document.getElementById("password").value;

  const confirmPassword =
    document.getElementById("confirmPassword").value;

  if (
    !businessName ||
    !ownerName ||
    !email ||
    !password ||
    !confirmPassword
  ) {
    showMessage("Please fill in all fields.", "error");
    return;
  }

  // Same rule as the server (utils/passwordPolicy.js).
  if (password.length < 8 || !password.trim() || new TextEncoder().encode(password).length > 72) {
    showMessage(
      "Use a password of 8 to 72 characters. Accented letters and emoji count as more than one.",
      "error"
    );
    return;
  }

  if (password !== confirmPassword) {
    showMessage("Passwords do not match.", "error");
    return;
  }

  const acceptTerms = document.getElementById("acceptTerms").checked;
  if (!acceptTerms) {
    showMessage("Please agree to the terms to create an account.", "error");
    document.getElementById("acceptTerms").focus();
    return;
  }

  try {
    signupBtn.disabled = true;
    signupBtn.textContent = "Creating account…";
    showMessage("", "");

    const data = await apiRequest(
      "/api/merchants/auth/register",
      {
        method: "POST",
        body: JSON.stringify({
          businessName,
          ownerName,
          email,
          password,
          platformType,
          acceptTerms
        })
      }
    );

    const token =
      data.token ||
      data.merchantToken ||
      data?.data?.token;

    if (token) {
      localStorage.setItem("merchantToken", token);
      localStorage.setItem(
        "merchantData",
        JSON.stringify(data)
      );

      showMessage(
        "Account created successfully. Redirecting...",
        "success"
      );

      setTimeout(() => {
        window.location.href = "./onboarding.html";
      }, 1000);
    } else {
      showMessage(
        "Account created successfully. Please login.",
        "success"
      );

      setTimeout(() => {
        window.location.href = "./index.html";
      }, 1000);
    }

  } catch (error) {
    console.error("Signup error:", error);

    showMessage(
      error.message ||
        "Something went wrong. Please try again.",
      "error"
    );
  } finally {
    signupBtn.disabled = false;
    signupBtn.textContent = "Create account";
  }
});