
const express = require("express");
const cors = require("cors");
const admin = require("firebase-admin");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

// =====================================
// FIREBASE ADMIN CONNECTION
// =====================================

const serviceAccount = require(
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
  "/etc/secrets/firebase-service-account.json"
);

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

const db = admin.firestore();
const messaging = admin.messaging();

const MARSHAL_ADMIN_UID = "EcWOngttGJMFS0Bc8sTVbggV4BC3";

// =====================================
// MIDDLEWARE
// =====================================

app.use(cors());
app.use(express.json({ limit: "1mb" }));

// =====================================
// HELPER FUNCTIONS
// =====================================

function tokenId(token) {
  return crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");
}

function isInvalidTokenError(errorCode) {
  return [
    "messaging/invalid-registration-token",
    "messaging/registration-token-not-registered"
  ].includes(errorCode);
}

console.log("MARSHAL SHOP notification server initialized.");
// =====================================
// WEBSITE FILES
// =====================================

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/manifest.json", (req, res) => {
  res.sendFile(path.join(__dirname, "manifest.json"));
});

app.get("/firebase-messaging-sw.js", (req, res) => {
  res.sendFile(path.join(__dirname, "firebase-messaging-sw.js"));
});

app.get("/icon-192.png", (req, res) => {
  res.sendFile(path.join(__dirname, "icon-192.png"));
});

app.get("/icon-512.png", (req, res) => {
  res.sendFile(path.join(__dirname, "icon-512.png"));
});

// =====================================
// HEALTH CHECK
// =====================================

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    service: "MARSHAL SHOP",
    status: "online"
  });
});

// =====================================
// PRODUCTS API
// =====================================

app.get("/api/products", async (req, res) => {
  try {
    const snapshot = await db.collection("products")
      .orderBy("createdAt", "desc")
      .get();

    const products = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    res.json({
      success: true,
      products
    });

  } catch (error) {
    console.error("Products error:", error);

    res.status(500).json({
      success: false,
      message: "Could not load products"
    });
  }
});
      
// =====================================
// REGISTER CUSTOMER DEVICE FOR PUSH
// =====================================

app.post("/api/notifications/register", async (req, res) => {
  try {
    const { token } = req.body || {};

    if (
      typeof token !== "string" ||
      token.length < 20 ||
      token.length > 4096
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid notification token is required"
      });
    }

    const id = tokenId(token);

    await db.collection("pushTokens").doc(id).set({
      token,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    return res.json({
      success: true,
      message: "Device registered successfully"
    });

  } catch (error) {
    console.error("Token registration error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not register this device"
    });
  }
});

// =====================================
// UNREGISTER CUSTOMER DEVICE
// =====================================

app.post("/api/notifications/unregister", async (req, res) => {
  try {
    const { token } = req.body || {};

    if (typeof token !== "string" || !token) {
      return res.status(400).json({
        success: false,
        message: "Notification token is required"
      });
    }

    await db.collection("pushTokens")
      .doc(tokenId(token))
      .delete();

    return res.json({
      success: true,
      message: "Device unregistered"
    });

  } catch (error) {
    console.error("Token removal error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not unregister device"
    });
  }
});

// =====================================
// ADMIN AUTHENTICATION
// =====================================

async function verifyAdmin(req, res, next) {
  try {
    const authHeader = req.headers.authorization || "";

    if (!authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required"
      });
    }

    const idToken = authHeader.substring(7);
    const decoded = await admin.auth().verifyIdToken(idToken);

    if (decoded.uid !== MARSHAL_ADMIN_UID) {
      return res.status(403).json({
        success: false,
        message: "Admin access denied"
      });
    }

    req.admin = decoded;
    next();

  } catch (error) {
    console.error("Admin authentication error:", error);

    return res.status(401).json({
      success: false,
      message: "Invalid or expired authentication"
    });
  }
}
// =====================================
// SEND PUSH NOTIFICATIONS
// ADMIN ONLY
// =====================================

app.post("/api/notifications/send", verifyAdmin, async (req, res) => {
  try {
    const { title, body, url } = req.body || {};

    if (
      typeof title !== "string" ||
      typeof body !== "string" ||
      !title.trim() ||
      !body.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Notification title and message are required"
      });
    }

    const safeTitle = title.trim().slice(0, 100);
    const safeBody = body.trim().slice(0, 500);

    const safeUrl =
      typeof url === "string" &&
      url.startsWith("/") &&
      !url.startsWith("//")
        ? url
        : "/";

    const snapshot = await db.collection("pushTokens").get();

    if (snapshot.empty) {
      return res.json({
        success: true,
        message: "No registered devices found",
        registered: 0,
        sent: 0,
        failed: 0
      });
    }

    const documents = snapshot.docs;
    let sent = 0;
    let failed = 0;
    let removed = 0;

    for (let i = 0; i < documents.length; i += 500) {
      const batchDocs = documents.slice(i, i + 500);

      const validDocs = batchDocs.filter(doc => {
        const data = doc.data();
        return typeof data.token === "string" && data.token.length > 20;
      });

      const invalidDocs = batchDocs.filter(doc => {
        const data = doc.data();
        return typeof data.token !== "string" || data.token.length <= 20;
      });

      for (const doc of invalidDocs) {
        await doc.ref.delete();
        removed++;
      }

      if (validDocs.length === 0) continue;

      const tokens = validDocs.map(doc => doc.data().token);

      const message = {
        tokens,
        notification: {
          title: safeTitle,
          body: safeBody
        },
        data: {
          title: safeTitle,
          body: safeBody,
          url: safeUrl
        },
        webpush: {
          fcmOptions: {
            link: "https://marshal-shop.onrender.com/"
          },
          notification: {
            icon: "/icon-192.png",
            badge: "/icon-192.png"
          }
        }
      };

      const response = await messaging.sendEachForMulticast(message);

      sent += response.successCount;
      failed += response.failureCount;

      const deletePromises = [];

      response.responses.forEach((result, index) => {
        if (!result.success) {
          const errorCode = result.error?.code || "unknown";

          console.error("FCM delivery error:", errorCode);

          if (isInvalidTokenError(errorCode)) {
            deletePromises.push(validDocs[index].ref.delete());
            removed++;
          }
        }
      });

      await Promise.all(deletePromises);
    }

    return res.json({
      success: true,
      message: "Notification sending completed",
      registered: documents.length,
      sent,
      failed,
      removed
    });

  } catch (error) {
    console.error("Notification sending error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not send notifications"
    });
  }
});
  
// =====================================
// COUNT REGISTERED CUSTOMER DEVICES
// ADMIN ONLY
// =====================================

app.get("/api/notifications/count", verifyAdmin, async (req, res) => {
  try {
    const snapshot = await db.collection("pushTokens").get();

    return res.json({
      success: true,
      count: snapshot.size
    });

  } catch (error) {
    console.error("Notification count error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not count registered devices"
    });
  }
});

// =====================================
// 404 HANDLER
// =====================================

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found"
  });
});

// =====================================
// START SERVER
// =====================================

app.listen(PORT, () => {
  console.log(`MARSHAL SHOP server running on port ${PORT}`);
});
  
