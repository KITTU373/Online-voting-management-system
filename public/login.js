// API_BASE comes from common.js

// Elements
const signInBtn = document.getElementById("signInBtn");
const signUpBtn = document.getElementById("signUpBtn");
const signInForm = document.getElementById("signInForm");
const signUpForm = document.getElementById("signUpForm");
const loginError = document.getElementById("loginError");
const registerError = document.getElementById("registerError");

// Switch forms
signInBtn.addEventListener("click", () => {
    signInForm.style.display = "block";
    signUpForm.style.display = "none";
    signInBtn.classList.add("active");
    signUpBtn.classList.remove("active");
    loginError.textContent = "";
    registerError.textContent = "";
});

signUpBtn.addEventListener("click", () => {
    signInForm.style.display = "none";
    signUpForm.style.display = "block";
    signUpBtn.classList.add("active");
    signInBtn.classList.remove("active");
    loginError.textContent = "";
    registerError.textContent = "";
});

// SIGN UP  ->  backend
signUpForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = document.getElementById("registerUsername").value.trim();
    const password = document.getElementById("registerPassword").value;

    registerError.textContent = "";

    if (password.length < 8) {
        registerError.style.color = "#ff4b2b";
        registerError.textContent = "Password must be at least 8 characters.";
        return;
    }

    try {
        const res = await fetch(`${API_BASE}/api/auth/signup`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password })
        });

        const data = await res.json();

        if (!data.success) {
            registerError.style.color = "#ff4b2b";
            registerError.textContent = data.message || "Registration failed.";
            return;
        }

        registerError.style.color = "lightgreen";
        registerError.textContent = "Registration successful! Please sign in.";
        signInBtn.click();
    } catch (err) {
        console.error(err);
        registerError.style.color = "#ff4b2b";
        registerError.textContent = "Error connecting to server.";
    }
});

// SIGN IN  ->  backend
signInForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = document.getElementById("loginUsername").value.trim();
    const password = document.getElementById("loginPassword").value;

    loginError.textContent = "";

    try {
        const res = await fetch(`${API_BASE}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password })
        });

        const data = await res.json();

        if (!data.success) {
            loginError.style.color = "#ff4b2b";
            loginError.textContent = data.message || "Login failed.";
            return;
        }

        // Save logged in user on frontend
        sessionStorage.setItem("isLoggedIn", "true");
        sessionStorage.setItem("currentUser", data.username);
        sessionStorage.setItem("token", data.token);

        window.location.href = "index.html";   // go to voting page
    } catch (err) {
        console.error(err);
        loginError.style.color = "#ff4b2b";
        loginError.textContent = "Error connecting to server.";
    }
});
