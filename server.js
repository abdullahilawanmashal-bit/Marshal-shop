
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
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

// Start server
app.listen(PORT, "0.0.0.0", () => {
  console.log(`MARSHAL SHOP API running on port ${PORT}`);
});
