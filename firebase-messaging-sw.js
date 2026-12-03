importScripts("https://www.gstatic.com/firebasejs/11.0.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/11.0.2/firebase-messaging-compat.js");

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
  const title = payload.notification?.title || "MARSHAL SHOP";

  const options = {
    body: payload.notification?.body ||
      "Akwai sabon bayani daga MARSHAL SHOP.",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: {
      url: payload.data?.url || "/"
    }
  };

  return self.registration.showNotification(title, options);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const url = new URL(
    event.notification.data?.url || "/",
    self.location.origin
  ).href;

  event.waitUntil(clients.openWindow(url));
});
