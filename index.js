        import { initializeApp } from "https://www.gstatic.com/firebasejs/12.12.0/firebase-app.js";
        import { getAuth, signInWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/12.12.0/firebase-auth.js";

        const firebaseConfig = {
            apiKey: "AIzaSyCLSv_PjFV0Fygq3eQ7cH6tZoAyvdvHloA",
            authDomain: "gimbo-adb82.firebaseapp.com",
            projectId: "gimbo-adb82",
            storageBucket: "gimbo-adb82.firebasestorage.app",
            messagingSenderId: "278449413041",
            appId: "1:278449413041:web:e275e41cb2f87d0dc6fb90",
            measurementId: "G-1DZ1TH1GTY",
        };

        const app = initializeApp(firebaseConfig);
        const auth = getAuth(app);

        // Expose to global scope so the main script can use them
        window._gymAuth = auth;
        window._gymSignIn = signInWithEmailAndPassword;
