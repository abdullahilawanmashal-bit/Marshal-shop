const express = require("express");
const cors = require("cors");
const admin = require("firebase-admin");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const SERVICE_ACCOUNT_PATH =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
  "/etc/secrets/firebase-service-account.json";

const MARSHAL_ADMIN_UID = "EcWOngttGJMFS0Bc8sTVbggV4BC3";

app.use(cors());
app.use(express.json({ limit: "2mb" }));

// FIREBASE INITIALIZATION

let db = null;
let messaging = null;
let firebaseReady = false;

try {
  if (!fs.existsSync(SERVICE_ACCOUNT_PATH)) {
    throw new Error("Firebase service account file was not found.");
  }

  const serviceAccount = JSON.parse(
    fs.readFileSync(SERVICE_ACCOUNT_PATH, "utf8")
  );

  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  }

  db = admin.firestore();
  messaging = admin.messaging();
  firebaseReady = true;

  console.log("MARSHAL SHOP Firebase connected.");
} catch (error) {
  console.error("Firebase initialization failed:", error.message);
}

function requireFirebase(req, res, next) {
  if (!firebaseReady || !db || !messaging) {
    return res.status(503).json({
      success: false,
      message: "Firebase is not connected."
    });
  }
  next();
}

// HELPERS

function cleanText(value, maxLength = 500) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function validImageUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";

  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return "";
    return url.href.slice(0, 2000);
  } catch {
    return "";
  }
}

function tokenId(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function isInvalidTokenError(code) {
  return [
    "messaging/invalid-registration-token",
    "messaging/registration-token-not-registered"
  ].includes(code);
}

function getBearerToken(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return "";
  return header.slice(7).trim();
}

// USER AUTHENTICATION

async function verifyUser(req, res, next) {
  try {
    const token = getBearerToken(req);

    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Please sign in first."
      });
    }

    const decoded = await admin.auth().verifyIdToken(token);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Your login has expired. Please sign in again."
    });
  }
}

// ADMIN AUTHENTICATION

async function verifyAdmin(req, res, next) {
  try {
    const token = getBearerToken(req);

    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Admin login required."
      });
    }

    const decoded = await admin.auth().verifyIdToken(token);

    if (decoded.uid !== MARSHAL_ADMIN_UID) {
      return res.status(403).json({
        success: false,
        message: "Access denied. Admin only."
      });
    }

    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Invalid admin login."
    });
  }
}

// BASIC ROUTES

app.get("/", (req, res) => {
  const indexFile = path.join(__dirname, "index.html");

  if (fs.existsSync(indexFile)) {
    return res.sendFile(indexFile);
  }

  res.json({
    name: "MARSHAL SHOP",
    message: "MARSHAL SHOP Backend API is running."
  });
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

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    service: "MARSHAL SHOP",
    status: "online",
    firebase: firebaseReady ? "connected" : "not connected"
  });
});

// PRODUCTS

app.get("/api/products", requireFirebase, async (req, res) => {
  try {
    const snapshot = await db
      .collection("products")
      .orderBy("createdAt", "desc")
      .limit(200)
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
    console.error("Get products:", error);

    res.status(500).json({
      success: false,
      message: "Could not load products."
    });
  }
});

app.post(
  "/api/products",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const name = cleanText(req.body.name, 120);
      const category = cleanText(req.body.category, 80);
      const description = cleanText(req.body.description, 1000);
      const image = validImageUrl(
        req.body.image || req.body.imageUrl
      );

      const price = Number(req.body.price);

      if (!name || !category || !Number.isFinite(price) || price < 0) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid product name, category and price."
        });
      }

      const product = {
        name,
        category,
        description,
        price,
        image,
        imageUrl: image,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };

      const docRef = await db.collection("products").add(product);

      res.status(201).json({
        success: true,
        message: "Product added successfully.",
        id: docRef.id,
        product: {
          id: docRef.id,
          ...product
        }
      });
    } catch (error) {
      console.error("Add product:", error);

      res.status(500).json({
        success: false,
        message: "Could not add product."
      });
    }
  }
);

app.delete(
  "/api/products/:id",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const id = cleanText(req.params.id, 150);

      if (!id || id.includes("/")) {
        return res.status(400).json({
          success: false,
          message: "Invalid product ID."
        });
      }

      const productRef = db.collection("products").doc(id);
      const product = await productRef.get();

      if (!product.exists) {
        return res.status(404).json({
          success: false,
          message: "Product not found."
        });
      }

      await productRef.delete();

      res.json({
        success: true,
        message: "Product deleted."
      });
    } catch (error) {
      console.error("Delete product:", error);

      res.status(500).json({
        success: false,
        message: "Could not delete product."
      });
    }
  }
);

// NOTICE

app.get("/api/notice", requireFirebase, async (req, res) => {
  try {
    const doc = await db.collection("siteContent").doc("notice").get();

    res.json({
      success: true,
      notice: doc.exists ? doc.data() : {
        active: false,
        title: "",
        message: ""
      }
    });
  } catch (error) {
    console.error("Get notice:", error);

    res.status(500).json({
      success: false,
      message: "Could not load notice."
    });
  }
});

app.post(
  "/api/notice",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const title = cleanText(req.body.title, 120);
      const message = cleanText(req.body.message, 1000);
      const active = req.body.active !== false;

      await db.collection("siteContent").doc("notice").set({
        title,
        message,
        active,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      res.json({
        success: true,
        message: "Notice published."
      });
    } catch (error) {
      console.error("Publish notice:", error);

      res.status(500).json({
        success: false,
        message: "Could not publish notice."
      });
    }
  }
);

// DISCOUNT

app.get("/api/discount", requireFirebase, async (req, res) => {
  try {
    const doc = await db.collection("siteContent").doc("discount").get();

    res.json({
      success: true,
      discount: doc.exists ? doc.data() : {
        active: false,
        title: "",
        message: "",
        percentage: 0
      }
    });
  } catch (error) {
    console.error("Get discount:", error);

    res.status(500).json({
      success: false,
      message: "Could not load discount."
    });
  }
});

app.post(
  "/api/discount",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const title = cleanText(req.body.title, 120);
      const message = cleanText(req.body.message, 500);
      const percentage = Number(req.body.percentage);
      const active = req.body.active !== false;

      if (
        !Number.isFinite(percentage) ||
        percentage < 0 ||
        percentage > 100
      ) {
        return res.status(400).json({
          success: false,
          message: "Discount percentage must be between 0 and 100."
        });
      }

      await db.collection("siteContent").doc("discount").set({
        title,
        message,
        percentage,
        active,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      res.json({
        success: true,
        message: "Discount published."
      });
    } catch (error) {
      console.error("Publish discount:", error);

      res.status(500).json({
        success: false,
        message: "Could not publish discount."
      });
    }
  }
);
// --------------------------------------------------
// CUSTOMER LIVE CHAT
// Firestore: chats/{customerUID}/messages/{messageID}
// --------------------------------------------------

app.post(
  "/api/chat/messages",
  requireFirebase,
  verifyUser,
  async (req, res) => {
    try {
      const uid = req.user.uid;
      const message = cleanText(req.body.message, 2000);
      const imageUrl = validImageUrl(
        req.body.imageUrl || req.body.image
      );
      const customerName = cleanText(req.body.name, 100) || "Customer";

      if (!message && !imageUrl) {
        return res.status(400).json({
          success: false,
          message: "Write a message or attach an image."
        });
      }

      const chatRef = db.collection("chats").doc(uid);
      const messageRef = chatRef.collection("messages").doc();

      const batch = db.batch();

      batch.set(messageRef, {
        sender: "customer",
        uid,
        name: customerName,
        message,
        imageUrl,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      batch.set(chatRef, {
        uid,
        customerName,
        lastMessage: message || "Image",
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        unreadByAdmin: true
      }, { merge: true });

      await batch.commit();

      res.status(201).json({
        success: true,
        message: "Message sent.",
        id: messageRef.id
      });
    } catch (error) {
      console.error("Customer chat:", error);

      res.status(500).json({
        success: false,
        message: "Could not send message."
      });
    }
  }
);

// CUSTOMER READS OWN MESSAGES

app.get(
  "/api/chat/messages",
  requireFirebase,
  verifyUser,
  async (req, res) => {
    try {
      const snapshot = await db
        .collection("chats")
        .doc(req.user.uid)
        .collection("messages")
        .orderBy("createdAt", "asc")
        .limit(200)
        .get();

      const messages = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));

      res.json({
        success: true,
        messages
      });
    } catch (error) {
      console.error("Read customer chat:", error);

      res.status(500).json({
        success: false,
        message: "Could not load messages."
      });
    }
  }
);

// ADMIN READS ALL CHATS

app.get(
  "/api/admin/chats",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const snapshot = await db
        .collection("chats")
        .orderBy("updatedAt", "desc")
        .limit(100)
        .get();

      const chats = snapshot.docs.map(doc => ({
        uid: doc.id,
        ...doc.data()
      }));

      res.json({
        success: true,
        chats
      });
    } catch (error) {
      console.error("Admin chat list:", error);

      res.status(500).json({
        success: false,
        message: "Could not load customer chats."
      });
    }
  }
);

// ADMIN READS ONE CUSTOMER'S MESSAGES

app.get(
  "/api/admin/chats/:uid/messages",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const uid = cleanText(req.params.uid, 150);

      if (!uid || uid.includes("/")) {
        return res.status(400).json({
          success: false,
          message: "Invalid customer ID."
        });
      }

      const snapshot = await db
        .collection("chats")
        .doc(uid)
        .collection("messages")
        .orderBy("createdAt", "asc")
        .limit(200)
        .get();

      const messages = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));

      await db.collection("chats").doc(uid).set({
        unreadByAdmin: false
      }, { merge: true });

      res.json({
        success: true,
        messages
      });
    } catch (error) {
      console.error("Admin read chat:", error);

      res.status(500).json({
        success: false,
        message: "Could not load chat messages."
      });
    }
  }
);

// ADMIN REPLIES

app.post(
  "/api/admin/chats/:uid/reply",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const uid = cleanText(req.params.uid, 150);
      const message = cleanText(req.body.message, 2000);
      const imageUrl = validImageUrl(
        req.body.imageUrl || req.body.image
      );

      if (!uid || uid.includes("/")) {
        return res.status(400).json({
          success: false,
          message: "Invalid customer ID."
        });
      }

      if (!message && !imageUrl) {
        return res.status(400).json({
          success: false,
          message: "Write a reply or attach an image."
        });
      }

      const chatRef = db.collection("chats").doc(uid);
      const messageRef = chatRef.collection("messages").doc();

      const batch = db.batch();

      batch.set(messageRef, {
        sender: "admin",
        uid: MARSHAL_ADMIN_UID,
        message,
        imageUrl,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      batch.set(chatRef, {
        lastMessage: message || "Image",
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        unreadByCustomer: true
      }, { merge: true });

      await batch.commit();

      res.status(201).json({
        success: true,
        message: "Reply sent."
      });
    } catch (error) {
      console.error("Admin chat reply:", error);

      res.status(500).json({
        success: false,
        message: "Could not send reply."
      });
    }
  }
);

// --------------------------------------------------
// PUSH NOTIFICATIONS
// --------------------------------------------------

app.post(
  "/api/notifications/register",
  requireFirebase,
  async (req, res) => {
    try {
      const token = cleanText(req.body.token, 5000);

      if (!token || token.length < 20) {
        return res.status(400).json({
          success: false,
          message: "Invalid notification token."
        });
      }

      const id = tokenId(token);

      await db.collection("pushTokens").doc(id).set({
        token,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });

      res.json({
        success: true,
        message: "Notification token registered."
      });
    } catch (error) {
      console.error("Register push token:", error);

      res.status(500).json({
        success: false,
        message: "Could not register notification token."
      });
    }
  }
);

app.post(
  "/api/notifications/unregister",
  requireFirebase,
  async (req, res) => {
    try {
      const token = cleanText(req.body.token, 5000);

      if (!token) {
        return res.status(400).json({
          success: false,
          message: "Notification token is required."
        });
      }

      await db.collection("pushTokens").doc(tokenId(token)).delete();

      res.json({
        success: true,
        message: "Notification token removed."
      });
    } catch (error) {
      console.error("Unregister push token:", error);

      res.status(500).json({
        success: false,
        message: "Could not remove notification token."
      });
    }
  }
);

// ADMIN COUNTS REGISTERED DEVICES

app.get(
  "/api/notifications/count",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const snapshot = await db.collection("pushTokens").get();

      res.json({
        success: true,
        count: snapshot.size
      });
    } catch (error) {
      console.error("Push token count:", error);

      res.status(500).json({
        success: false,
        message: "Could not count notification tokens."
      });
    }
  }
);

// ADMIN SENDS PUSH NOTIFICATION

app.post(
  "/api/notifications/send",
  requireFirebase,
  verifyAdmin,
  async (req, res) => {
    try {
      const title = cleanText(req.body.title, 120);
      const body = cleanText(req.body.body, 500);
      const url = cleanText(req.body.url, 500) || "/";

      if (!title || !body) {
        return res.status(400).json({
          success: false,
          message: "Notification title and message are required."
        });
      }

      const snapshot = await db.collection("pushTokens").get();

      const tokens = snapshot.docs
        .map(doc => doc.data().token)
        .filter(token => typeof token === "string" && token.length > 20);

      if (!tokens.length) {
        return res.json({
          success: true,
          sent: 0,
          failed: 0,
          message: "No registered devices yet."
        });
      }

      let sent = 0;
      let failed = 0;

      for (let i = 0; i < tokens.length; i += 500) {
        const chunk = tokens.slice(i, i + 500);

        const response = await messaging.sendEachForMulticast({
          tokens: chunk,
          notification: {
            title,
            body
          },
          data: {
            url
          },
          webpush: {
            fcmOptions: {
              link: url
            }
          }
        });

        sent += response.successCount;
        failed += response.failureCount;

        const batch = db.batch();

        response.responses.forEach((result, index) => {
          if (result.error && isInvalidTokenError(result.error.code)) {
            const badToken = chunk[index];

            batch.delete(
              db.collection("pushTokens").doc(tokenId(badToken))
            );
          }
        });

        await batch.commit();
      }

      res.json({
        success: true,
        sent,
        failed,
        message: "Notification sending completed."
      });
    } catch (error) {
      console.error("Send notifications:", error);

      res.status(500).json({
        success: false,
        message: "Could not send notifications."
      });
    }
  }
);

// --------------------------------------------------
// ERROR HANDLING
// --------------------------------------------------

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API route not found."
  });
});

// START SERVER

app.listen(PORT, () => {
  console.log(`MARSHAL SHOP server running on port ${PORT}`);
});
                                              
