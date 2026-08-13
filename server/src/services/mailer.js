const nodemailer = require("nodemailer");
const axios = require("axios");

const transporter = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 465,
  secure: true,
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
  tls: {
    rejectUnauthorized: false,
  },
});

// Verify SMTP connection on startup
transporter.verify((error, success) => {
  if (error) {
    console.error("❌ SMTP Transporter configuration error:", error.message);
  } else {
    console.log("✅ SMTP Transporter is ready to send messages");
  }
});

const sendActionEmail = async ({ to, subject, html, plainText, templateParams }) => {
  console.log(`[Mailer] Preparing email dispatch to: ${to}`);

  // 1. Try EmailJS if credentials are set
  if (
    process.env.EMAILJS_SERVICE_ID &&
    process.env.EMAILJS_TEMPLATE_ID &&
    process.env.EMAILJS_PUBLIC_KEY
  ) {
    try {
      console.log("[Mailer] Attempting EmailJS send...");
      await axios.post("https://api.emailjs.com/api/v1.0/email/send", {
        service_id: process.env.EMAILJS_SERVICE_ID,
        template_id: process.env.EMAILJS_TEMPLATE_ID,
        user_id: process.env.EMAILJS_PUBLIC_KEY,
        template_params: {
          to_email: to,
          subject: subject,
          message: plainText || html,
          ...templateParams,
        },
      });
      console.log(`[Mailer] EmailJS Send Success to: ${to}`);
      return { success: true, method: "emailjs" };
    } catch (err) {
      console.error("❌ EmailJS sending failed:", err.response?.data || err.message);
      // Fallback to SMTP if SMTP is configured
      if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
        throw new Error(`EmailJS failed: ${err.message} and SMTP is not configured.`);
      }
      console.log("🔄 Falling back to SMTP...");
    }
  }

  // 2. SMTP Transporter
  if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
    console.log(`[Mailer] Attempting SMTP send to ${to} using user: ${process.env.EMAIL_USER}`);
    try {
      const info = await transporter.sendMail({
        from: `"SprintIQ Alerts" <${process.env.EMAIL_USER}>`,
        to,
        subject,
        html,
      });
      console.log(`[Mailer] SMTP Send Success! Message ID: ${info.messageId}`);
      return { success: true, method: "smtp", messageId: info.messageId };
    } catch (smtpErr) {
      console.error(`[Mailer] SMTP Send Failure for recipient ${to}:`, smtpErr.message);
      throw smtpErr;
    }
  }

  throw new Error("Neither EmailJS nor SMTP credentials are configured.");
};

module.exports = { sendActionEmail };

