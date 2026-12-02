
const express = require("express");
const cors = require("cors");
const admin = require("firebase-admin");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

// Firebase Admin connection
const serviceAccount = require(
  "/etc/secrets/firebase-service-account.json"
);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();
const messaging = admin.messaging();

app.use(cors());
app.use(express.json());

// Home route
app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "Welcome to MARSHAL SHOP API",
    status: "Server is running"
  });
});

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    service: "MARSHAL SHOP",
    status: "online"
  });
});

// Products route
app.get("/api/products", (req, res) => {
  res.json({
    success: true,
    products: []
  });
});

// Register customer notification token
app.post("/api/notifications/register", async (req, res) => {
  try {
    const { token } = req.body;

    if (!token || typeof token !== "string" || token.length > 4096) {
      return res.status(400).json({
        success: false,
        message: "Valid notification token required"
      });
    }

    const id = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    await db.collection("pushTokens").doc(id).set({
      token,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    res.json({
      success: true,
      message: "Notification token registered"
    });
  } catch (error) {
    console.error("Token registration error:", error);
    res.status(500).json({
      success: false,
      message: "Could not register token"
    });
  }
});

// Admin-only notification sending
app.post("/api/notifications/send", async (req, res) => {
  try {
    const authHeader = req.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7)
      : null;

    if (!idToken) {
      return res.status(401).json({
        success: false,
        message: "Authentication required"
      });
    }

    const decoded = await admin.auth().verifyIdToken(idToken);

    if (decoded.uid !== "EcWOngttGJMFS0Bc8sTVbggV4BC3") {
      return res.status(403).json({
        success: false,
        message: "Admin access only"
      });
    }

    const { title, body, url } = req.body;

    if (
      typeof title !== "string" || !title.trim() ||
      typeof body !== "string" || !body.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Notification title and message are required"
      });
    }

    const snapshot = await db.collection("pushTokens").get();
    const tokens = snapshot.docs
      .map(doc => doc.data().token)
      .filter(token => typeof token === "string");

    if (tokens.length === 0) {
      return res.json({
        success: true,
        message: "No registered customers yet",
        sent: 0
      });
    }

    let successCount = 0;
    let failureCount = 0;
    const invalidIds = [];

    for (let i = 0; i < tokens.length; i += 500) {
      const batch = tokens.slice(i, i + 500);

      const result = await messaging.sendEachForMulticast({
        tokens: batch,
        notification: {
          title: title.trim(),
          body: body.trim()
        },
        data: {
          url: typeof url === "string" ? url : "/"
        }
      });

      successCount += result.successCount;
      failureCount += result.failureCount;

      result.responses.forEach((response, index) => {
        if (
          !response.success &&
          (
            response.error?.code === "messaging/invalid-registration-token" ||
            response.error?.code === "messaging/registration-token-not-registered"
          )
        ) {
          const id = crypto
            .createHash("sha256")
            .update(batch[index])
            .digest("hex");

          invalidIds.push(id);
        }
      });
    }

    await Promise.all(
      invalidIds.map(id =>
        db.collection("pushTokens").doc(id).delete()
      )
    );

    res.json({
      success: true,
      sent: successCount,
      failed: failureCount
    });
  } catch (error) {
    console.error("Notification sending error:", error);
    res.status(500).json({
      success: false,
      message: "Notification sending failed"
    });
  }
});

// Start server
app.listen(PORT, "0.0.0.0", () => {
  console.log(`MARSHAL SHOP API running on port ${PORT}`);
});
      
