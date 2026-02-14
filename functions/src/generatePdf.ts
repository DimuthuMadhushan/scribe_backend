import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import PDFDocument from "pdfkit";

export const generatePdf = functions
  .runWith({memory: "512MB", timeoutSeconds: 120})
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "unauthenticated user."
      );
    }

    try {
      const userId = context.auth.uid;

      const {id} = data;
      console.log(id);
      if (!id) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Invalid arguments provided."
        );
      }
      const taskRef = admin.firestore().collection("tasks").doc(id);

      const taskSnapshot = await taskRef.get();

      if (!taskSnapshot.exists) {
        throw new functions.https.HttpsError("not-found", "Task not found.");
      }

      const userRecord = await admin.auth().getUser(context.auth.uid);

      const taskData = taskSnapshot.data();
      console.log(taskData);
      if (!taskData || taskData.createdBy !== userId) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "You do not have permission to view this task"
        );
      }

      const sections = taskData?.sections;

      const name = userRecord.displayName != undefined ? userRecord.displayName : "";
      const date = taskData?.createdAt?.toDate()?.toLocaleDateString();
      const doc = new PDFDocument();

      const buffers: any[] = [];

      doc.on("data", buffers.push.bind(buffers));
      doc.fontSize(12).text(date, 60, 40);

      doc.fontSize(12).text(name, 60, 40, {align: "right"});

      doc.moveDown(2);

      sections.forEach((item: { title: any; transcription: any }) => {
        const capitalizeFirstLetter = (text: string) =>
          text.charAt(0).toUpperCase() + text.slice(1);
        const title = capitalizeFirstLetter(item.title);
        const transcription = capitalizeFirstLetter(item.transcription);
        doc
          .font("Helvetica-Bold")
          .fontSize(16)
          .text(title, {underline: false});
        doc.moveDown(0.5);
        doc.font("Helvetica").fontSize(12).text(transcription);
        doc.moveDown(1);
      });

      doc.end();
      const pdfBuffer: any = await new Promise((resolve, reject) => {
        doc.on("end", () => resolve(Buffer.concat(buffers)));
        doc.on("error", reject);
      });

      return {pdfBase64: pdfBuffer.toString("base64")};
    } catch (error) {
      console.error("Error fetching tasks:", error);
      throw new functions.https.HttpsError(
        "not-found",
        "Failed to fetch tasks."
      );
    }
  });
