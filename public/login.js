// Login page: sign in, sign up with a registration code, and reset a password.
// API_BASE comes from common.js

const tabs = {
  signin: { form: document.getElementById("signInForm"), button: document.getElementById("signInBtn") },
  signup: { form: document.getElementById("signUpForm"), button: document.getElementById("signUpBtn") },
  reset: { form: document.getElementById("resetForm"), button: null }
};
const loginError = document.getElementById("loginError");
const registerError = document.getElementById("registerError");
const resetError = document.getElementById("resetError");

function setMessage(el, message, ok) {
  el.textContent = message || "";
  el.classList.toggle("is-ok", Boolean(ok));
}

function show(name) {
  Object.entries(tabs).forEach(([key, { form, button }]) => {
    form.hidden = key !== name;
    if (button) button.classList.toggle("active", key === name);
  });
  [loginError, registerError, resetError].forEach((el) => setMessage(el, ""));
}

tabs.signin.button.addEventListener("click", () => show("signin"));
tabs.signup.button.addEventListener("click", () => show("signup"));
document.getElementById("forgotLink").addEventListener("click", () => show("reset"));
document.getElementById("backToSignIn").addEventListener("click", () => show("signin"));

async function postJson(path, body) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json();
}

// SIGN UP
tabs.signup.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = document.getElementById("registerUsername").value.trim();
  setMessage(registerError, "");
  try {
    const data = await postJson("/api/auth/signup", {
      voterId: document.getElementById("registerVoterId").value.trim(),
      code: document.getElementById("registerCode").value.trim(),
      username,
      password: document.getElementById("registerPassword").value
    });
    if (!data.success) return setMessage(registerError, data.message || "Registration failed.");

    tabs.signup.form.reset();
    show("signin");
    document.getElementById("loginUsername").value = username;
    setMessage(loginError, "Registration successful. Please sign in.", true);
  } catch (err) {
    console.error(err);
    setMessage(registerError, "Error connecting to server.");
  }
});

// SIGN IN
tabs.signin.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  setMessage(loginError, "");
  try {
    const data = await postJson("/api/auth/login", {
      username: document.getElementById("loginUsername").value.trim(),
      password: document.getElementById("loginPassword").value
    });
    if (!data.success) return setMessage(loginError, data.message || "Login failed.");

    sessionStorage.setItem("isLoggedIn", "true");
    sessionStorage.setItem("currentUser", data.username);
    sessionStorage.setItem("token", data.token);
    window.location.href = "index.html";
  } catch (err) {
    console.error(err);
    setMessage(loginError, "Error connecting to server.");
  }
});

// RESET PASSWORD
tabs.reset.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = document.getElementById("resetUsername").value.trim();
  setMessage(resetError, "");
  try {
    const data = await postJson("/api/auth/reset-password", {
      username,
      code: document.getElementById("resetCode").value.trim(),
      newPassword: document.getElementById("resetPassword").value
    });
    if (!data.success) return setMessage(resetError, data.message || "Could not change the password.");

    tabs.reset.form.reset();
    show("signin");
    document.getElementById("loginUsername").value = username;
    setMessage(loginError, "Password changed. Please sign in.", true);
  } catch (err) {
    console.error(err);
    setMessage(resetError, "Error connecting to server.");
  }
});
