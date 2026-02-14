import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import {NotificationReadType, NotificationStatus} from "./enum";
import * as logger from "firebase-functions/logger";

export const getNotifications = functions.https.onCall(
  async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "unauthenticated user."
      );
    }

    try {
      const userId = context.auth.uid;

      const userNotificationsSnapshot = await admin
        .firestore()
        .collection("notifications")
        .where("userId", "==", userId)
        .orderBy("createdAt", "desc")
        .get();

      let userNotifications: any[];
      if (userNotificationsSnapshot.docs.length > 0) {
        userNotifications = userNotificationsSnapshot.docs.map(
          (doc) => ({
            id: doc.id,
            ...doc.data(),
          })
        );
      } else {
        userNotifications = [];
      }
      return userNotifications;
    } catch (error) {
      logger.error("Error fetching notifications:", error);
      throw new functions.https.HttpsError(
        "not-found",
        "Failed to fetch notifications."
      );
    }
  }
);

export const markNotificationAsRead = functions.https.onCall(
  async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "The function must be called while authenticated."
      );
    }

    try {
      const userId = context.auth.uid;
      const {notificationId, notificationReadType} = data;

      const notificationsRef = admin
        .firestore()
        .collection("notifications");

      if (notificationId) {
        const docRef = notificationsRef.doc(notificationId);
        const docSnapshot = await docRef.get();

        if (!docSnapshot.exists) {
          throw new functions.https.HttpsError(
            "not-found",
            `Notification with ID ${notificationId} not found.`
          );
        }

        const notificationData = docSnapshot.data();
        if (notificationData?.userId !== userId) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "You do not have permission to perform this action"
          );
        }

        await docRef.update({status: NotificationStatus.READ});
        return [{...docSnapshot.data(), id: docSnapshot.id}];
      } else if (notificationReadType === NotificationReadType.ALL) {
        const querySnapshot = await notificationsRef
          .where("userId", "==", userId)
          .where("status", "==", NotificationStatus.UNREAD)
          .get();

        const batch = admin.firestore().batch();
        const updatedNotifications: any[] = [];

        querySnapshot.forEach((doc) => {
          batch.update(doc.ref, {status: NotificationStatus.READ});
          updatedNotifications.push({...doc.data(), id: doc.id});
        });

        await batch.commit();
        return updatedNotifications;
      } else {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Invalid arguments provided. Expected either a notification ID or notificationReadType set to ALL."
        );
      }
    } catch (error) {
      logger.error("Error marking notifications as read:", error);
      throw new functions.https.HttpsError(
        "internal",
        "Failed to mark notifications as read."
      );
    }
  }
);
