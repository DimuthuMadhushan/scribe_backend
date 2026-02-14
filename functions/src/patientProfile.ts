import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import {DocumentData, Query} from "firebase-admin/firestore";

export const addPatient = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "unauthenticated user.");
  }

  try {
    const doctorId = context.auth.uid;

    const {firstName = null, lastName, email = null, dob = null, phoneNumber = null} = data;

    if (!lastName) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Invalid arguments provided - LastName is required."
      );
    }

    // Generate a unique ID for the patient
    // const patientId = admin.firestore().collection("patients").doc().id;

    // Prepare patient data object
    const patientData = {
      firstName,
      lastName,
      email,
      dob,
      phoneNumber,
      doctorId, // Link patient to the authenticated doctor
      lastName_lowercase: lastName.toLowerCase(), // Add a lowercase field for case-insensitive search
      createdAt: admin.firestore.FieldValue.serverTimestamp(), // Store the creation time
    };

    // Save the patient data under the doctor's patients collection
    const patientRef = await admin
      .firestore()
      .collection("users")
      .doc(doctorId)
      .collection("patients")
      .add(patientData);

    const patient = {
      ...patientData,
      patientId: patientRef.id,
    };

    return patient; // return patient
  } catch (error) {
    console.error("Error adding patient:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to add patient. Please try again later."
    );
  }
});

export const updatePatient = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "unauthenticated user.");
  }

  try {
    const doctorId = context.auth.uid;
    const {patientId, ...updatedFields} = data;

    if (!patientId) {
      throw new functions.https.HttpsError("invalid-argument", "Patient ID is required.");
    }

    // Validate that at least one field is provided for update
    if (Object.keys(updatedFields).length === 0) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "No fields to update provided."
      );
    }

    // Reference to the specific patient document
    const patientRef = admin
      .firestore()
      .collection("users")
      .doc(doctorId)
      .collection("patients")
      .doc(patientId);

    // Check if the patient exists
    const patientDoc = await patientRef.get();
    if (!patientDoc.exists) {
      throw new functions.https.HttpsError("not-found", "Patient not found.");
    }

    if (updatedFields.lastName) {
      updatedFields.lastName_lowercase = updatedFields.lastName.toLowerCase();
    }

    // Perform the update
    await patientRef.update({
      ...updatedFields,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(), // Record the update time
    });

    // Fetch the updated patient data
    const updatedPatient = (await patientRef.get()).data();

    return updatedPatient;
  } catch (error) {
    console.error("Error updating patient:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to update patient. Please try again later."
    );
  }
});

export const listPatients = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Unauthenticated user.");
  }

  try {
    const doctorId = context.auth.uid;
    const pageNumber = parseInt(data.pageNumber) || 1;
    const pageSize = parseInt(process.env.PAGE_SIZE || "10");
    const searchTerm = data.searchTerm?.toLowerCase() || null;

    if (pageNumber < 1) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Page number must be greater than 0."
      );
    }

    const patientsRef = admin
      .firestore()
      .collection("users")
      .doc(doctorId)
      .collection("patients");

    let query: Query<DocumentData> = patientsRef; // Explicitly declare the type as Query<DocumentData>
    if (searchTerm) {
      query = query
        .where("lastName_lowercase", ">=", searchTerm)
        .where("lastName_lowercase", "<", `${searchTerm}\uf8ff`);
    }

    query = query.orderBy("createdAt", "desc").limit(pageSize);

    // Handle pagination: skip documents for earlier pages
    if (pageNumber > 1) {
      const offsetQuery = query.limit((pageNumber - 1) * pageSize);
      const offsetSnapshot = await offsetQuery.get();

      const lastDoc = offsetSnapshot.docs[offsetSnapshot.docs.length - 1];
      if (lastDoc) {
        query = query.startAfter(lastDoc);
      }
    }

    const snapshot = await query.get();

    // Map patients data
    const patients = snapshot.docs.map((doc) => ({
      patientId: doc.id,
      ...doc.data(),
    }));

    // Get total count
    const totalCountSnapshot = await patientsRef.count().get();
    const totalCount = totalCountSnapshot.data().count;

    return {
      patients,
      totalCount,
    };
  } catch (error) {
    console.error("Error fetching paginated patients:", error);
    throw new functions.https.HttpsError("internal", "Failed to fetch paginated patients.");
  }
});

export const deletePatient = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Unauthenticated user.");
  }

  try {
    const doctorId = context.auth.uid;
    const {patientId, deleteTasks} = data;

    if (!patientId) {
      throw new functions.https.HttpsError("invalid-argument", "Patient ID is required.");
    }

    const db = admin.firestore();
    const patientRef = db
      .collection("users")
      .doc(doctorId)
      .collection("patients")
      .doc(patientId);

    // Check if patient exists
    const patientSnapshot = await patientRef.get();
    if (!patientSnapshot.exists) {
      throw new functions.https.HttpsError("not-found", "Patient not found.");
    }

    const tasksRef = db.collection("tasks");

    if (deleteTasks) {
      // Delete all tasks assigned to the patient
      const taskSnapshot = await tasksRef.where("patientId", "==", patientId).get();
      const deletePromises = taskSnapshot.docs.map((doc) => doc.ref.delete());
      await Promise.all(deletePromises);
    } else {
      // Remove patient reference from tasks (set patientId to null)
      const taskSnapshot = await tasksRef.where("patientId", "==", patientId).get();
      const updatePromises = taskSnapshot.docs.map((doc) =>
        doc.ref.update({patientId: null})
      );
      await Promise.all(updatePromises);
    }

    await patientRef.delete();

    return {success: true, message: `Patient ${patientId} and associated tasks updated.`};
  } catch (error) {
    console.error("Error deleting patient:", error);
    throw new functions.https.HttpsError("internal", "Failed to delete patient. Please try again later.");
  }
});

export const getPatientTasks = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Unauthenticated user.");
  }

  try {
    const doctorId = context.auth.uid;
    const {patientId} = data;
    const pageNumber = parseInt(data.pageNumber) || 1;
    const pageSize = process.env.PAGE_SIZE;

    if (pageNumber < 1) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Page number must be greater than 0."
      );
    }

    if (!patientId) {
      throw new functions.https.HttpsError("invalid-argument", "Patient ID is required.");
    }

    const db = admin.firestore();
    const patientRef = db
      .collection("users")
      .doc(doctorId)
      .collection("patients")
      .doc(patientId);

    // Check if patient exists
    const patientSnapshot = await patientRef.get();
    if (!patientSnapshot.exists) {
      throw new functions.https.HttpsError("not-found", "Patient not found.");
    }

    let query = db
      .collection("tasks")
      .where("patientId", "==", patientId)
      .orderBy("createdAt", "desc")
      .limit(parseInt(pageSize!));

    if (pageNumber > 1) {
      const previousPageSnapshot = await query.limit((pageNumber - 1) * parseInt(pageSize!)).get();
      const lastDoc = previousPageSnapshot.docs[previousPageSnapshot.docs.length - 1];

      if (lastDoc) {
        query = query.startAfter(lastDoc);
      }
    }

    const snapshot = await query.get();

    const tasks = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    // Get the total count of tasks for the patient
    const totalCountQuery = db.collection("tasks").where("patientId", "==", patientId).count();
    const totalCountSnapshot = await totalCountQuery.get();
    const totalCount = totalCountSnapshot.data().count;

    return {
      success: true,
      tasks,
      totalCount,
    };
  } catch (error) {
    console.error("Error retrieving patient tasks:", error);
    throw new functions.https.HttpsError("internal", "Failed to retrieve patient tasks. Please try again later.");
  }
});
