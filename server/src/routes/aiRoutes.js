const express = require("express");
const router = express.Router();
const protect = require("../middlewares/authMiddleware");
const aiController = require("../controllers/aiController");

router.post("/recommendations", protect, aiController.getRecommendations);

module.exports = router;
