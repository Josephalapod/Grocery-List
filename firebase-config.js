// App connection settings: Firebase (sync) and the recipe proxy.
//
// FIREBASE_CONFIG — for sync.
// Paste the firebaseConfig values from the Firebase console here:
// Project settings (gear icon) → General → Your apps → SDK setup and configuration → Config.
// Leave it as null to keep the app local-only.
//
// These values are not secret. Who can read or change your list is controlled by the
// Firestore rules you publish in the console, not by hiding this file.

window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyAszyorJNBJGclt9aflfpuDMon7kS5iygw",
  authDomain: "grocery-list-a89be.firebaseapp.com",
  projectId: "grocery-list-a89be",
  storageBucket: "grocery-list-a89be.firebasestorage.app",
  messagingSenderId: "692793244863",
  appId: "1:692793244863:web:441f4b57f8a63d0f6d9a0a"
};

/* Example of what it should look like when filled in:
window.FIREBASE_CONFIG = {
  apiKey: "AIza...",
  authDomain: "grocery-list-1234.firebaseapp.com",
  projectId: "grocery-list-1234",
  storageBucket: "grocery-list-1234.firebasestorage.app",
  messagingSenderId: "123456789012",
  appId: "1:123456789012:web:abc123def456"
};
*/

// RECIPE_PROXY — your Cloudflare Worker address, for fetching recipes reliably.
// Leave as null to use the free public proxies only.
window.RECIPE_PROXY = "https://grocery-recipe-proxy.josephalapodmolluskon.workers.dev";
