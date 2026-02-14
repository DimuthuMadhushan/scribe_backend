import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import {FieldValue} from "firebase-admin/firestore";

interface Template {
    id: string;
    title: string;
    sections: any[];
    createdBy: string;
    createdAt: FirebaseFirestore.Timestamp;
    isDefaultTemplate?: boolean;
}

export const createTemplate = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "unauthenticated user."
    );
  }

  try {
    const {title, sections} = data;

    if (!title || !Array.isArray(sections)) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Invalid arguments provided."
      );
    }

    const docRef = await admin.firestore().collection("templates").add({
      title,
      sections,
      createdBy: context.auth.uid,
      createdAt: FieldValue.serverTimestamp(),
    });

    const docSnapshot = await docRef.get();
    const docData = docSnapshot.data();

    const response = {
      id: docRef.id,
      title,
      sections,
      createdBy: context.auth.uid,
      createdAt: docData?.createdAt,
    };

    return response;
  } catch (error) {
    console.error("Error creating template:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to create template."
    );
  }
});

export const getAllTemplates = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "unauthenticated user."
    );
  }

  try {
    const userId = context.auth.uid;

    // Retrieve the default template
    const defaultTemplateId = process.env.DEFAULT_TEMPLATE;
    const defaultTemplateDoc = await admin
      .firestore()
      .collection("templates")
      .doc(defaultTemplateId!)
      .get();

    let defaultTemplate = null;
    if (defaultTemplateDoc.exists) {
      defaultTemplate = {
        id: defaultTemplateDoc.id,
        ...defaultTemplateDoc.data(),
        isDefaultTemplate: true,
      } as Template;
    }

    const userTemplatesSnapshot = await admin
      .firestore()
      .collection("templates")
      .where("createdBy", "==", userId)
      .orderBy("createdAt", "desc")
      .get();

    let userTemplates:any[];
    if (userTemplatesSnapshot.docs.length > 0) {
      userTemplates = userTemplatesSnapshot.docs
        .filter((doc) => doc.id !== defaultTemplateId)
        .map((doc) => ({
          id: doc.id,
          ...doc.data(),
        }));
    } else {
      userTemplates = [];
    }

    // Combine user templates and the default template
    const allTemplates = [...userTemplates!];
    if (defaultTemplate) {
      allTemplates.unshift(defaultTemplate);
    }

    return allTemplates;
  } catch (error) {
    console.error("Error fetching templates:", error);
    throw new functions.https.HttpsError(
      "not-found",
      "Failed to fetch templates."
    );
  }
});

export const deleteTemplate = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "unauthenticated user."
    );
  }

  try {
    const userId = context.auth.uid;

    const {templateId} = data;

    if (!templateId) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Invalid arguments provided."
      );
    }

    const templateRef = admin
      .firestore()
      .collection("templates")
      .doc(templateId);

    const docSnapshot = await templateRef.get();
    if (!docSnapshot.exists) {
      throw new functions.https.HttpsError(
        "not-found",
        "Template not found."
      );
    }

    const templateData = docSnapshot.data();
    if (!templateData || templateData.createdBy !== userId) {
      throw new functions.https.HttpsError(
        "permission-denied",
        "You do not have permission to delete this template."
      );
    }

    await templateRef.delete();

    return {success: true, message: "Template deleted successfully."};
  } catch (error) {
    console.error("Error deleting template:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to delete template."
    );
  }
});
