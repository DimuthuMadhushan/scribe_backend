import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import {RoleType, SectionStatus, TaskStatus} from "./enum";
import {FieldValue} from "firebase-admin/firestore";

interface Section {
    id: string;
    title: string;
    audioLink: string;
    status: SectionStatus;
    transcription: string;
    duration: number;
    sectionIndex: number;
}

interface TaskDocument {
    title: string;
    templateId: string;
    templateName: string;
    status: TaskStatus;
    duration: number;
    createdBy: string;
    createdAt: admin.firestore.FieldValue;
    updatedAt: admin.firestore.FieldValue | null;
    sections: Section[];
    comment?: string;
}

export const acceptTranscription = functions.https.onCall(
  async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "Unauthenticated user."
      );
    }

    try {
      const {id, sections} = data;

      if (!id || !Array.isArray(sections)) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Invalid arguments provided."
        );
      }
      const userData = await admin
        .firestore()
        .collection("users")
        .doc(context.auth.uid)
        .get();
      const taskRef = admin.firestore().collection("tasks").doc(id);
      const taskSnapshot = await taskRef.get();

      if (!taskSnapshot.exists) {
        throw new functions.https.HttpsError(
          "not-found",
          "Task not found."
        );
      }

      const taskData: TaskDocument = taskSnapshot.data() as TaskDocument;

      try {
        if (
          !taskData ||
          (taskData.createdBy !== context.auth.uid &&
              userData.data()?.roleType !== RoleType.ADMIN)
        ) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "You do not have permission to perform this action."
          );
        }
      } catch (error) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "You do not have permission to perform this action."
        );
      }

      const updatedSections = taskData.sections.map((section) => {
        if (
          sections.some((argSection) => section.id === argSection.id)
        ) {
          return {...section, status: SectionStatus.APPROVED};
        }
        return section;
      });

      const allSectionsApproved = updatedSections.every(
        (section) => section.status === SectionStatus.APPROVED
      );
      const taskStatus = allSectionsApproved ?
        TaskStatus.APPROVED :
        taskData.status;

      const updateObject: Partial<TaskDocument> = {
        sections: updatedSections,
        status: taskStatus,
        updatedAt: FieldValue.serverTimestamp(),
      };

      await taskRef.update(updateObject);
      const updatedTaskSnapshot = await taskRef.get();
      const updatedTaskData = updatedTaskSnapshot.data();

      return updatedTaskData ?
        {
          ...updatedTaskData,
          id: updatedTaskSnapshot.id,
        } :
        null;
    } catch (error) {
      logger.error("Error accepting transcription:", error);
      throw new functions.https.HttpsError(
        "internal",
        "Failed to accept transcription"
      );
    }
  }
);

export const requestReEval = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "Unauthenticated user."
    );
  }

  try {
    const {taskId, sectionId} = data;

    if (!taskId || !sectionId) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Invalid arguments provided."
      );
    }

    const userDetails = await admin
      .firestore()
      .collection("users")
      .doc(context.auth.uid)
      .get();

    if (userDetails.data()?.roleType !== RoleType.PRO) {
      throw new functions.https.HttpsError(
        "permission-denied",
        "You do not have permission to perform this action."
      );
    }

    const taskRef = admin.firestore().collection("tasks").doc(taskId);
    const taskSnapshot = await taskRef.get();

    if (!taskSnapshot.exists) {
      throw new functions.https.HttpsError(
        "not-found",
        "Task not found."
      );
    }

    const taskData: TaskDocument = taskSnapshot.data() as TaskDocument;

    if (!taskData || taskData.createdBy !== context.auth.uid) {
      throw new functions.https.HttpsError(
        "permission-denied",
        "You do not have permission to perform this action."
      );
    }

    const updatedSections = taskData.sections.map((section) => {
      if (
        section.id === sectionId &&
                section.status === SectionStatus.READY
      ) {
        return {...section, status: SectionStatus.RE_EVAL};
      }
      return section;
    });

    const updatedObject: Partial<TaskDocument> = {
      sections: updatedSections,
      status: TaskStatus.RE_OPEN,
      updatedAt: FieldValue.serverTimestamp(),
    };

    await taskRef.update(updatedObject);

    const updatedTaskSnapshot = await taskRef.get();
    const updatedTaskData = updatedTaskSnapshot.data();

    return updatedTaskData ?
      {
        ...updatedTaskData,
        id: updatedTaskSnapshot.id,
      } :
      null;
  } catch (error) {
    logger.error("Error re-eval transcription:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to request re-eval transcription"
    );
  }
});

export const updateTranscription = functions.https.onCall(
  async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "Unauthenticated user."
      );
    }

    try {
      const {taskId, sectionId, transcription} = data;

      if (!taskId || !sectionId || !transcription) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Invalid arguments provided."
        );
      }

      const userData = await admin
        .firestore()
        .collection("users")
        .doc(context.auth.uid)
        .get();

      if (userData.data()?.roleType !== RoleType.ADMIN) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "You do not have permission to perform this action."
        );
      }

      const taskRef = admin.firestore().collection("tasks").doc(taskId);
      const taskSnapshot = await taskRef.get();

      if (!taskSnapshot.exists) {
        throw new functions.https.HttpsError(
          "not-found",
          "Task not found."
        );
      }

      const taskData = taskSnapshot.data() as TaskDocument;

      const updatedSections = taskData.sections.map((section) => {
        if (section.id === sectionId) {
          return {
            ...section,
            transcription: transcription,
            status: SectionStatus.READY,
          };
        }
        return section;
      });

      const allSectionsApproved = updatedSections.every(
        (section: Section) => section.status === SectionStatus.READY
      );
      const newTaskStatus = allSectionsApproved ?
        TaskStatus.READY :
        taskData?.status;

      const updatedObject = {
        sections: updatedSections,
        status: newTaskStatus,
        updatedAt: FieldValue.serverTimestamp(),
      };

      await taskRef.update(updatedObject);

      const updatedTaskSnapshot = await taskRef.get();
      const updatedTaskData = updatedTaskSnapshot.data();

      return updatedTaskData ?
        {
          ...updatedTaskData,
          id: updatedTaskSnapshot.id,
        } :
        null;
    } catch (error) {
      logger.error("Transcription update failed:", error);
      throw new functions.https.HttpsError(
        "internal",
        "Transcription update failed."
      );
    }
  }
);
