import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import {TaskStatus} from "./enum";

export const getMetrics = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "unauthenticated user."
    );
  }

  try {
    const userId = context.auth.uid;

    const completedTasksSnapshot = await admin
      .firestore()
      .collection("tasks")
      .where("createdBy", "==", userId)
      .where("status", "==", TaskStatus.APPROVED)
      .get();

    let completedTaskCount = 0;
    let totalDurationInSeconds = 0;
    let timeSaved = 0;

    completedTasksSnapshot.forEach((doc) => {
      const taskData = doc.data();
      completedTaskCount++;
      if (taskData.duration) {
        totalDurationInSeconds += taskData.duration;
      }
    });

    timeSaved = totalDurationInSeconds * 9;

    return {
      completedTaskCount,
      totalDurationInSeconds,
      timeSaved,
    };
  } catch (error) {
    logger.error("Error fetching metrics:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to fetch metrics."
    );
  }
});
