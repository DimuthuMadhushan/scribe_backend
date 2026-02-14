import * as admin from "firebase-admin";


admin.initializeApp();

export * from "./user";
export * from "./template";
export * from "./task";
export * from "./reviewTask";
export * from "./notification";
export * from "./dashboard";
export * from "./inAppPurchase";
export * from "./generatePdf";
export * from "./patientProfile";
export * from "./webhook";
export * from "./deepgramWebhook";
export * from "./processTranscriptionTask";
