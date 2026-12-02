
const express = require("express");
const cors = require("cors");
const admin = require("firebase-admin");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

// =====================================
// FIREBASE ADMIN CONNECTION
// =====================================

const serviceAccount = require(
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
  "/etc/secrets/firebase-service-account.json"
);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();
const messaging = admin.messaging();

// ADMIN UID
const MARSHAL_ADMIN_UID = "EcWOngttGJMFS0Bc8sTVbggV4BC3";

// =====================================
// MIDDLEWARE
// =====================================

app.use(cors());
app.use(express.json({ limit: "1mb" }));

// =====================================
// HOME ROUTE
// =====================================

app.get("/", (req, res) => {
  res.json({
    success: true,
    service: "MARSHAL SHOP API",
    message: "Welcome to MARSHAL SHOP",
    status: "Server is running"
  });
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
// REGISTER CUSTOMER NOTIFICATION TOKEN
// =====================================

app.post("/api/notifications/register", async (req, res) => {
  try {
    const { token } = req.body;

    if (
      !token ||
      typeof token !== "string" ||
      token.length > 4096
    ) {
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
      token: token,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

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

// =====================================
// REMOVE CUSTOMER NOTIFICATION TOKEN
// =====================================

app.post("/api/notifications/unregister", async (req, res) => {
  try {
    const { token } = req.body;

    if (!token || typeof token !== "string") {
      return res.status(400).json({
        success: false,
        message: "Valid token required"
      });
    }

    const id = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    await db.collection("pushTokens").doc(id).delete();

    res.json({
      success: true,
      message: "Notification token removed"
    });

  } catch (error) {
    console.error("Unregister error:", error);

    res.status(500).json({
      success: false,
      message: "Could not remove token"
    });
  }
});

// =====================================
// VERIFY ADMIN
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

    const idToken = authHeader.slice(7);

    const decoded = await admin.auth()
      .verifyIdToken(idToken);

    if (decoded.uid !== MARSHAL_ADMIN_UID) {
      return res.status(403).json({
        success: false,
        message: "Admin access only"
      });
    }

    req.adminUser = decoded;

    next();

  } catch (error) {
    console.error("Admin verification error:", error);

    return res.status(401).json({
      success: false,
      message: "Invalid authentication"
    });
  }
}

// =====================================
// SEND PUSH NOTIFICATIONS TO CUSTOMERS
// =====================================

app.post(
  "/api/notifications/send",
  verifyAdmin,
  async (req, res) => {

    try {
      const { title, body, url } = req.body;

      if (
        typeof title !== "string" ||
        !title.trim() ||
        typeof body !== "string" ||
        !body.trim()
      ) {
        return res.status(400).json({
          success: false,
          message: "Notification title and message are required"
        });
      }

      const snapshot = await db
        .collection("pushTokens")
        .get();

      const tokens = snapshot.docs
        .map(doc => ({
          id: doc.id,
          token: doc.data().token
        }))
        .filter(item =>
          typeof item.token === "string" &&
          item.token.length > 0
        );

      if (tokens.length === 0) {
        return res.json({
          success: true,
          message: "No registered customers yet",
          sent: 0,
          failed: 0
        });
      }

      let successCount = 0;
      let failureCount = 0;

      const invalidIds = [];

      // FCM supports up to 500 tokens per multicast request.
      for (let i = 0; i < tokens.length; i += 500) {

        const batch = tokens.slice(i, i + 500);

        const result = await messaging.sendEachForMulticast({
          tokens: batch.map(item => item.token),

          notification: {
            title: title.trim(),
            body: body.trim()
          },

          data: {
            url:
              typeof url === "string" &&
              url.startsWith("/") &&
              !url.startsWith("//")
                ? url
                : "/"
          },

          webpush: {
            notification: {
              title: title.trim(),
              body: body.trim(),
              icon: "/icon-192.png"
            },
            fcmOptions: {
              link: "/"
            }
          }
        });

        successCount += result.successCount;
        failureCount += result.failureCount;

        result.responses.forEach((response, index) => {

          if (!response.success) {

            const errorCode = response.error?.code;

            if (
              errorCode ===
                "messaging/invalid-registration-token" ||
              errorCode ===
                "messaging/registration-token-not-registered"
            ) {
              invalidIds.push(batch[index].id);
            }

            console.error(
              "FCM delivery error:",
              errorCode
            );
          }

        });
      }

      // Delete expired or invalid tokens.
      for (let i = 0; i < invalidIds.length; i += 500) {

        const batch = invalidIds.slice(i, i + 500);

        const firestoreBatch = db.batch();

        batch.forEach(id => {
          firestoreBatch.delete(
            db.collection("pushTokens").doc(id)
          );
        });

        await firestoreBatch.commit();
      }

      res.json({
        success: true,
        message: "Notification sending completed",
        total: tokens.length,
        sent: successCount,
        failed: failureCount,
        removedInvalidTokens: invalidIds.length
      });

    } catch (error) {

      console.error("Notification sending error:", error);

      res.status(500).json({
        success: false,
        message: "Notification sending failed"
      });

    }

  }
);

// =====================================
// ADMIN: COUNT REGISTERED CUSTOMERS
// =====================================

app.get(
  "/api/notifications/count",
  verifyAdmin,
  async (req, res) => {

    try {
      const snapshot = await db
        .collection("pushTokens")
        .get();

      res.json({
        success: true,
        registeredCustomers: snapshot.size
      });

    } catch (error) {

      console.error("Token count error:", error);

      res.status(500).json({
        success: false,
        message: "Could not count customers"
      });

    }

  }
);

// =====================================
// 404 ROUTE
// =====================================

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found"
  });
});

// =====================================
// SERVER START
// =====================================

app.listen(PORT, () => {
  console.log(
    `MARSHAL SHOP API running on port ${PORT}`
  );
});
          
