importScripts("https://www.gstatic.com/firebasejs/13.4.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/13.4.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyC9IFnV0q0LSU4AQcWJPtJj9p1hYUnCD_0",
  authDomain: "mashal-shop.firebaseapp.com",
  projectId: "mashal-shop",
  storageBucket: "mashal-shop.firebasestorage.app",
  messagingSenderId: "684753959732",
  appId: "1:684753959732:web:ff51a8c38d43d6ba648361"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title =
    payload.notification?.title || "MARSHAL SHOP";

  const options = {
    body:
      payload.notification?.body ||
      "You have a new update from MARSHAL SHOP.",
    icon: "/favicon.ico",
    badge: "/favicon.ico",
    data: {
      url: payload.data?.url || "/"
    }
  };

  self.registration.showNotification(title, options);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const url = event.notification.data?.url || "/";

  event.waitUntil(
    clients.openWindow(url)
  );
});
                      
