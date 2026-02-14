/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import {FieldValue} from "firebase-admin/firestore";
import speech from "@google-cloud/speech";
import {NotificationStatus, RoleType, SectionStatus, TaskStatus, TaskType} from "./enum";
import * as logger from "firebase-functions/logger";
import {PubSub} from "@google-cloud/pubsub";
import {v4 as uuidv4} from "uuid";
import sgMail from "@sendgrid/mail";
import {createClient, CallbackUrl} from "@deepgram/sdk";
import fetch from "node-fetch";
import {getStorage} from "firebase-admin/storage";

const pubsub = new PubSub();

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
  patientId?: string;
  comprehension?: string;
  superBill?: string;
}
const bucket = getStorage().bucket();
export const createTask = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "unauthenticated user.");
  }
  const deepgram = createClient(process.env.DEEPGRAM_API_KEY);
  console.log("deepgram client---------------", deepgram);
  const webhookUrl = process.env.DEEPGRAM_WEBHOOK_URL as string;


  try {
    const {
      title,
      templateId,
      templateName,
      taskId,
      sections,
      comment,
      taskType,
      patientId,
      comprehensionStatus,
      superBillStatus,
    } = data;

    const userData = await admin.firestore().collection("users").doc(context.auth.uid).get();

    if (userData.data()?.roleType !== RoleType.PRO) {
      if (comprehensionStatus || superBillStatus) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Comprehension and SuperBill are only available for PRO users."
        );
      }
    }

    // retrieve patient information
    let patientData;
    if (patientId) {
      const patientRef = admin
        .firestore()
        .collection("users")
        .doc(context.auth.uid)
        .collection("patients")
        .doc(patientId);
      const patientDoc = await patientRef.get();
      patientData = patientDoc.data();
    }

    console.log(`data: ${data}`);
    // Calculate total duration from sections
    let totalDuration;
    if (sections) {
      totalDuration = sections.reduce((acc: number, curr: any) => acc + curr.duration, 0);
    }
    console.log(`total duration for task ${taskId}: `, totalDuration);
    let tskStatus: string;
    let sectionType: string;
    if (taskType === TaskType.DRAFT) {
      tskStatus = TaskStatus.DRAFT;
      sectionType = SectionStatus.DRAFT;
    } else {
      tskStatus = TaskStatus.IN_PROGRESS;
      sectionType = SectionStatus.OPEN;
    }

    if (taskId) {
      if (!taskId) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Invalid arguments provided."
        );
      }
      const taskRef = admin.firestore().collection("tasks").doc(taskId);
      const taskSnapshot = await taskRef.get();

      if (!taskSnapshot.exists) {
        throw new functions.https.HttpsError("not-found", "Task not found.");
      }

      const taskData: TaskDocument = taskSnapshot.data() as TaskDocument;

      if (!taskData || taskData.createdBy !== context.auth.uid) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "You do not have permission to perform this action."
        );
      }
      if (taskData.status !== TaskStatus.OPEN && taskData.status !== TaskStatus.DRAFT) {
        throw new functions.https.HttpsError(
          "unavailable",
          "You can not perform this action at the moment."
        );
      }

      let updatedSections;
      if (sections) {
        console.log("updating sections with deepgram transcription---------------------------");
        updatedSections = taskData.sections
          .map((existingSection) => async () => {
            const matchingSection = sections.find(
              (incomingSection: Section) => incomingSection.id === existingSection.id
            );

            if (matchingSection) {
              if (taskType === TaskType.COMPLETE && matchingSection.audioUrl === "") {
                console.log("audio url is empty.. skipping deepgram transcription");
                return null;
              }
              console.log("audio url is not empty.. calling deepgram transcription====================");
              const audioUrl = process.env.STORAGE_URL_AUDIO + existingSection.audioLink + ".wav";
              const res = await fetch(audioUrl);
              console.log("fetch response", res);
              const audioBuffer = Buffer.from(await res.arrayBuffer());
              console.log("audio buffer", audioBuffer);
              const {result, error} =
              await deepgram.listen.prerecorded.transcribeFileCallback(
                audioBuffer,
                new CallbackUrl(webhookUrl),
                {
                  model: "nova-3",
                  language: "en",
                  smart_format: true,
                  measurements: true,
                  numerals: true,
                  callback_metadata: JSON.stringify({
                    taskId: taskId,
                    sectionId: existingSection.id,
                    userId: taskData.createdBy,
                  }),
                }
              );
              console.log("deepgram response", result, error);
              if (error) {
                throw new Error(`Deepgram transcription error: ${JSON.stringify(error)}`);
              }
              return {...existingSection, ...matchingSection};
            }

            return existingSection;
          })
          .filter((section) => section !== null);
      }

      const updateObject = {
        title: title ? title : taskData.title,
        duration: totalDuration,
        status: tskStatus,
        sections: updatedSections ? updatedSections : taskData.sections,
        comment: comment ? comment : taskData.comment,
        patientId: patientId ? patientId : taskData.patientId,
        comprehension: taskData.comprehension ? taskData.comprehension : null,
        superBill: taskData.superBill ? taskData.superBill : null,
        updatedAt: FieldValue.serverTimestamp(),
      };

      await taskRef.update(updateObject);

      const updatedDocSnapshot = await admin
        .firestore()
        .collection("tasks")
        .doc(taskId)
        .get();
      const updatedDocData = updatedDocSnapshot.data();

      if (taskType === TaskType.COMPLETE) {
        pubsub.topic("tasks-to-transcribe").publishMessage({
          data: Buffer.from(JSON.stringify({taskId: taskId})),
        });
        let msg: string;

        if (taskData.status === TaskStatus.DRAFT) {
          msg = `Your transcription request for ${updatedDocData?.title} has been submitted successfully.`;
        } else {
          msg = `Your updated task ${updatedDocData?.title} has been submitted successfully for transcription.`;
        }
        await admin.firestore().collection("notifications").add({
          message: msg,
          userId: context.auth.uid,
          status: NotificationStatus.UNREAD,
          createdAt: FieldValue.serverTimestamp(),
        });
      }
      const response = {
        patient: patientData,
        ...updatedDocData,
      };
      return response;
    } else {
      console.log("task id not found.. continuing with the else operation");
      if (!title || typeof title !== "string" || title.trim().length === 0) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Title is required and must be a non-empty string."
        );
      }

      if (!Array.isArray(sections) || sections.length === 0) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Sections are required and cannot be empty."
        );
      }
      console.log("fetching user record");
      const userRecord = await admin.auth().getUser(context.auth.uid);

      console.log("creating task doc");
      const docRef = await admin
        .firestore()
        .collection("tasks")
        .add({
          title,
          templateId,
          templateName,
          duration: totalDuration,
          status: tskStatus,
          sections: sections.map((section: any, index: number) => ({
            ...section,
            id: uuidv4(),
            status: sectionType,
            transcription: "",
          })),
          comment: comment,
          patientId: patientId || null,
          createdBy: context.auth.uid,
          userEmail: userRecord.email?.toLowerCase() || null,
          comprehensionStatus: comprehensionStatus || null,
          superBillStatus: superBillStatus || null,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: null,
        });
      const snapshot = await docRef.get();

      if (!snapshot.exists) {
        console.log("No such document!");
      } else {
        const data = snapshot.data();
        const savedSections = data?.sections || [];
        const taskId = data?.id;
        console.log("data: +++++++++++++", data);
        console.log("taskId: ///////////", taskId);
        console.log("docrefId: ///////))))))))))))))////", docRef.id);
        await Promise.all(
          savedSections.map(async (section: Section) => {
          // const audioUrl = `${process.env.STORAGE_URL_AUDIO}${section.audioLink}.wav`;
          // console.log(audioUrl);
            console.log("xxxxxxxxxxxxxxxxxxx:", section);
            const gsPath = `audio/${section.audioLink}.wav`;
            // const [url] = await bucket.file(gsPath).getSignedUrl({
            //   action: "read",
            //   expires: Date.now() + 60 * 60 * 1000, // 1 hour
            // });
            // const res = await fetch(url);
            // const audioBuffer = Buffer.from(await res.arrayBuffer());
            const file = bucket.file(gsPath);

            // Get the metadata to read the download token
            const [metadata] = await file.getMetadata();
            const token = metadata.metadata?.firebaseStorageDownloadTokens;
            if (!token) {
              throw new functions.https.HttpsError("not-found", "Audio file download token not found.");
            }

            // Build the HTTPS URL
            const audioUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(gsPath)}?alt=media&token=${token}`;
            const res = await fetch(audioUrl);
            const audioBuffer = Buffer.from(await res.arrayBuffer());
            const callbackMetadata =
            JSON.stringify({
              taskId: taskId,
              sectionId: section.id,
            });

            const {result, error} =
      await deepgram.listen.prerecorded.transcribeFileCallback(
        audioBuffer,
        new CallbackUrl(webhookUrl),
        {
          model: "nova-3",
          language: "en",
          smart_format: true,
          measurements: true,
          numerals: true,
          extra: [`sectionId:${section.id}`, `taskId:${docRef.id}`],
          metadata: callbackMetadata,
        }
      );
            console.log(result);
            if (error) {
              throw new Error(`Deepgram transcription error: ${JSON.stringify(error)}`);
            }
          })
        );
      }
      console.log("--------------------", sections[0]);


      console.log("fetched doc snapshot");
      const docSnapshot = await docRef.get();
      const docData = docSnapshot.data();
      console.log(`fetched doc data: ${docData}`);

      if (taskType === TaskType.COMPLETE) {
        pubsub.topic("tasks-to-transcribe").publishMessage({
          data: Buffer.from(JSON.stringify({taskId: docRef.id})),
        });
        await admin
          .firestore()
          .collection("notifications")
          .add({
            message: `Your transcription request for ${docData?.title} has been submitted successfully.`,
            userId: context.auth.uid,
            status: NotificationStatus.UNREAD,
            createdAt: FieldValue.serverTimestamp(),
          });
      }

      const response = {
        id: docRef.id,
        patient: patientData,
        ...docData,
      };

      return response;
    }
  } catch (error) {
    logger.error("Error creating task:", error);
    throw new functions.https.HttpsError("internal", "Failed to create task");
  }
});

// export const transcribeSingleOpenTask = functions.pubsub
//   .topic("tasks-to-transcribe")
//   .onPublish(async (message, context) => {
//     let docRef;
//     let taskId;
//     try {
//       console.log("message data/////////////////////////////: ", message.data);
//       const base64String = Buffer.from(message.data, "binary").toString();
//       const decodedString = Buffer.from(base64String, "base64").toString("utf8");
//       const jsonData = JSON.parse(decodedString);
//       taskId = jsonData.taskId;
//       docRef = admin.firestore().collection("tasks").doc(taskId);
//     } catch (error) {
//       logger.error("Error retrivng task:", error);
//       throw new functions.https.HttpsError("internal", "Failed to retrive task");
//     }

//     try {
//       logger.info(`Transcription process starting for task ${taskId}`);

//       const docSnapshot = await docRef.get();

//       if (!docSnapshot.exists) {
//         logger.error(`Task ${taskId} does not exist.`);
//         return null;
//       }

//       const taskData = docSnapshot.data();
//       if (taskData?.status !== TaskStatus.OPEN) {
//         return null;
//       }
//       const sections = taskData?.sections || [];


//       logger.info("Changing task status to inprogress");
//       await docRef.update({
//         status: TaskStatus.IN_PROGRESS,
//         updatedAt: FieldValue.serverTimestamp(),
//       });

//       for (const section of sections) {
//         try {
//           if (section.audioLink.trim() != "") {
//             logger.info(
//               `Transcription process starting for audio ${section.audioLink}.wav`
//             );


//           }
//         } catch (error) {
//           logger.error(`Error transcribing audio ${section.audioLink}:`, error);
//           await docRef.update({
//             status: TaskStatus.OPEN,
//             updatedAt: FieldValue.serverTimestamp(),
//           });
//         }
//       }

//       return null;
//     } catch (error) {
//       logger.error("Error processing task:", error);
//       throw new functions.https.HttpsError("internal", "Failed to process task");
//     }
//   });

export const checkOperationStatus = functions.pubsub
  .schedule("every 5 minutes")
  .onRun(async () => {
    logger.info("running checkOperationStatus cron job");
    const client = new speech.SpeechClient();

    const snapshot = await admin
      .firestore()
      .collection("operations")
      .where("status", "==", false)
      .get();

    for (const doc of snapshot.docs) {
      const operationData = doc.data();
      const {operationName, taskId, sectionId} = operationData;

      logger.info("Checking long running recognition", operationName, taskId);

      try {
        const operation = await client.checkLongRunningRecognizeProgress(operationName);

        if (operation.done) {
          logger.info(`Operation ${operationName} completed.`);

          const taskDocRef = admin
            .firestore()
            .collection("tasks")
            .doc(operationData.taskId);
          const taskSnapshot = await taskDocRef.get();

          if (!taskSnapshot.exists) {
            logger.error(`Task ${operationData.taskId} does not exist.`);
            continue;
          }

          const taskData = taskSnapshot.data();
          let sections = taskData?.sections || [];

          const sectionToUpdate = sections.find(
            (section: Section) => section.id === sectionId
          ) as Section;

          if (!sectionToUpdate) {
            logger.error(`Section ${sectionId} does not exist in task ${taskId}.`);
            continue;
          }

          const sectionToUpdateIndex = sections.findIndex(
            (section: Section) => section.id === sectionId
          );
          if (sectionToUpdateIndex !== -1) {
            const [transcriptionResponse] = await operation.promise();
            logger.info(
              `Transcription response: ${JSON.stringify(
                transcriptionResponse.results
              )}`
            );

            logger.info("operation response: ", transcriptionResponse);
            let transcription = "";
            if (transcriptionResponse && transcriptionResponse.results) {
              transcription = transcriptionResponse.results
                .map((result: any) => {
                  if (result.alternatives && result.alternatives.length > 0) {
                    return result.alternatives[0].transcript || "";
                  }
                  return "";
                })
                .join(" ");
              logger.info("transcription: ", transcription);
            }
            transcription = transcription.trim().replace(/\s+/g, " ");
            transcription =
              transcription.charAt(0).toUpperCase() + transcription.slice(1);
            transcription = transcription
              .replace(/\s+([,.?])/g, "$1")
              .replace(/([,.?])(\S)/g, "$1 $2");
            transcription = transcription.replace(/ ([.])/g, ".");
            transcription = transcription.replace(
              /([.?\n])\s*(\w)/g,
              (match, p1, p2) => p1 + " " + p2.toUpperCase()
            );
            transcription = transcription.replace(
              /(\n)\s*(\w)/g,
              (match, p1, p2) => p1 + p2.toUpperCase()
            );
            if (!/[.?!]$/.test(transcription)) {
              transcription += ".";
            }
            const formattedTranscription = transcription.trim();
            const formattingPrompt = `Correct punctuation and format for following text: ${formattedTranscription}`;
            const formattedTranscriptionWithOpenAI = await callOpenAIApi(formattingPrompt, true);
            sections[sectionToUpdateIndex].transcription = formattedTranscriptionWithOpenAI;
            sections[sectionToUpdateIndex].status = SectionStatus.READY;
          }

          const sectionsWithAudioLink = (sections = sections.filter(
            (section: Section) => section.audioLink.trim() !== ""
          ));
          const allSectionsApproved = sectionsWithAudioLink.every(
            (section: Section) => section.status === SectionStatus.READY
          );
          const newTaskStatus = allSectionsApproved ? TaskStatus.READY : taskData?.status;

          if (newTaskStatus === TaskStatus.READY) {
            sections = sections.filter(
              (section: Section) => section.audioLink.trim() !== ""
            );

            logger.info(`Transcription process completed for task ${taskId}.`);

            const fullTranscription = sections
              .map((section: Section) => section.transcription)
              .join(" ");

            if (taskData?.comprehensionStatus == true) {
              const comprehensionPrompt = `Do not include any extra information, only answer. Create a SOAP note for patient encounter from this audio transcription: ${fullTranscription}`;
              const soapNote = await callOpenAIApi(comprehensionPrompt, false);

              await admin.firestore().collection("tasks").doc(taskId).update({
                Comprehension: soapNote,
                updatedAt: FieldValue.serverTimestamp(),
              });
            }

            if (taskData?.superBillStatus == true) {
              const superbillPrompt = `Create a super bill for patient encounter, maximize revenue while maintaining consensus from this audio transcription: ${fullTranscription}`;
              const superBillNote = await callOpenAIApi(superbillPrompt, false);

              await admin.firestore().collection("tasks").doc(taskId).update({
                superbill: superBillNote,
                updatedAt: FieldValue.serverTimestamp(),
              });
            }

            await admin
              .firestore()
              .collection("notifications")
              .add({
                message: `Completed the transcription of ${taskData?.title}.`,
                userId: taskData?.createdBy,
                status: NotificationStatus.UNREAD,
                createdAt: FieldValue.serverTimestamp(),
              });

            const userRecord = await admin.auth().getUser(taskData?.createdBy);

            if (userRecord.email !== null) {
              sgMail.setApiKey(process.env.SENDGRID_API_KEY!);
              const msg = {
                to: userRecord.email,
                from: process.env.SENDGRID_SENDER_EMAIL!,
                subject: "Completed the transcription" + ` of ${taskData?.title}.`,
                text:
                  `The transcription for "${taskData?.title}"` +
                  " has been completed successfully.",
                html:
                  "<p><strong>The transcription for" +
                  ` "${taskData?.title}" has been completed` +
                  " successfully.</strong></p>",
              };
              await sgMail.send(msg);
            }
          }

          logger.info("Changing task status");
          await taskDocRef.update({
            sections: sections,
            status: newTaskStatus,
            updatedAt: FieldValue.serverTimestamp(),
          });

          await doc.ref.delete();
        }
      } catch (error) {
        logger.error(`Error checking operation ${operationName}:`, error);
        continue;
      }
    }
  });

export const getTask = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "unauthenticated user.");
  }

  try {
    const userId = context.auth.uid;

    const {id} = data;

    if (!id) {
      throw new functions.https.HttpsError("invalid-argument", "Invalid arguments provided.");
    }

    const taskRef = admin.firestore().collection("tasks").doc(id);

    const taskSnapshot = await taskRef.get();

    if (!taskSnapshot.exists) {
      throw new functions.https.HttpsError("not-found", "Task not found.");
    }

    const userDetails = await admin.firestore().collection("users").doc(userId).get();

    if (userDetails.data()?.roleType === RoleType.ADMIN) {
      const taskData = taskSnapshot.data();
      // retrieve patient information
      let patientData;
      if (taskData?.patientId) {
        const patientRef = admin
          .firestore()
          .collection("users")
          .doc(context.auth.uid)
          .collection("patients")
          .doc(taskData.patientId);
        const patientDoc = await patientRef.get();
        patientData = patientDoc.data();
      }
      return {
        patient: patientData,
        ...taskData,
      };
    }

    const taskData = taskSnapshot.data();
    if (!taskData || taskData.createdBy !== userId) {
      throw new functions.https.HttpsError(
        "permission-denied",
        "You do not have permission to view this task"
      );
    }

    // retrieve patient information
    let patientData;
    if (taskData?.patientId) {
      const patientRef = admin
        .firestore()
        .collection("users")
        .doc(context.auth.uid)
        .collection("patients")
        .doc(taskData.patientId);
      const patientDoc = await patientRef.get();
      patientData = patientDoc.data();
    }

    return {
      patient: patientData,
      ...taskData,
    };
  } catch (error) {
    console.error("Error fetching tasks:", error);
    throw new functions.https.HttpsError("not-found", "Failed to fetch tasks.");
  }
});

export const getPaginatedAllTasks = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "unauthenticated user.");
  }

  try {
    const userId = context.auth.uid;
    const pageNumber = parseInt(data.pageNumber) || 1;
    const pageSize = process.env.PAGE_SIZE;

    if (pageNumber < 1) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Page number must be greater than 0."
      );
    }

    const userDetails = await admin.firestore().collection("users").doc(userId).get();
    const userRole = userDetails.data()?.roleType;

    let query;
    let totalCountQuery;
    if (userRole === RoleType.ADMIN) {
      if (data.searchTerm) {
        const searchTerm = data.searchTerm;
        query = admin
          .firestore()
          .collection("tasks")
          .where("status", "in", [TaskStatus.OPEN, TaskStatus.RE_OPEN, TaskStatus.READY])
          .where("userEmail", ">=", searchTerm.toLowerCase())
          .where("userEmail", "<", `${searchTerm.toLowerCase()}\uf8ff`);
        totalCountQuery = query.count();
      } else {
        query = admin
          .firestore()
          .collection("tasks")
          .where("status", "in", [TaskStatus.OPEN, TaskStatus.RE_OPEN, TaskStatus.READY]);
        totalCountQuery = query.count();
      }
    } else {
      query = admin
        .firestore()
        .collection("tasks")
        .where("createdBy", "==", userId)
        .where("status", "!=", TaskStatus.APPROVED);
      totalCountQuery = query.count();
    }

    query = query.orderBy("createdAt", "desc").limit(parseInt(pageSize!));

    if (pageNumber > 1) {
      const lastDocSnapshot = await query.limit((pageNumber - 1) * parseInt(pageSize!)).get();

      const lastDoc = lastDocSnapshot.docs[lastDocSnapshot.docs.length - 1];

      if (lastDoc) {
        query = query.startAfter(lastDoc);
      }
    }

    const snapshot = await query.get();

    let tasksWithPatientData: any[] = [];
    if (!snapshot.empty) {
      const taskDocs = snapshot.docs;

      // Retrieve patient data for tasks that have a `patientId`
      const tasks = await Promise.all(
        taskDocs.map(async (doc) => {
          const task = {
            id: doc.id,
            ...(doc.data() as TaskDocument),
          };

          let patientData = null;

          if (task.patientId) {
            const patientRef = admin
              .firestore()
              .collection("users")
              .doc(userId)
              .collection("patients")
              .doc(task.patientId);

            const patientDoc = await patientRef.get();
            if (patientDoc.exists) {
              patientData = {
                id: patientDoc.id,
                ...patientDoc.data(),
              };
            }
          }

          return {
            patient: patientData,
            ...task,
          };
        })
      );

      tasksWithPatientData = tasks;
    }

    /* const isPageNumberProvided = !isNaN(data.pageNumber);

      if (!isPageNumberProvided) {
        const totalCountSnapshot = await admin
          .firestore()
          .collection("tasks")
          .count()
          .get();
        const totalCount = totalCountSnapshot.data().count;
        return {tasks, totalCount};
      } */
    const totalCountSnapshot = await totalCountQuery.get();
    const totalCount = totalCountSnapshot.data().count;

    return {tasks: tasksWithPatientData, totalCount};
  } catch (error) {
    console.error("Error fetching paginated tasks:", error);
    throw new functions.https.HttpsError("internal", "Failed to fetch paginated tasks.");
  }
});

export const getPaginatedCompletedTasks = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "unauthenticated user.");
  }

  try {
    const userId = context.auth.uid;
    const pageNumber = parseInt(data.pageNumber) || 1;
    const pageSize = process.env.PAGE_SIZE;

    if (pageNumber < 1) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Page number must be greater than 0."
      );
    }

    const userDetails = await admin.firestore().collection("users").doc(userId).get();
    const userRole = userDetails.data()?.roleType;

    let query;
    let totalCountQuery;
    if (userRole === RoleType.ADMIN) {
      query = admin
        .firestore()
        .collection("tasks")
        .where("status", "==", TaskStatus.APPROVED);
      totalCountQuery = query.count();
    } else {
      query = admin
        .firestore()
        .collection("tasks")
        .where("createdBy", "==", userId)
        .where("status", "==", TaskStatus.APPROVED);
      totalCountQuery = query.count();
    }

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    query = query.orderBy("createdAt", "desc").limit(parseInt(pageSize!));

    if (pageNumber > 1) {
      const lastDocSnapshot = await query.limit((pageNumber - 1) * parseInt(pageSize!)).get();

      const lastDoc = lastDocSnapshot.docs[lastDocSnapshot.docs.length - 1];

      if (lastDoc) {
        query = query.startAfter(lastDoc);
      }
    }

    const snapshot = await query.get();

    let tasksWithPatientData: any[] = [];
    if (!snapshot.empty) {
      const taskDocs = snapshot.docs;

      // Retrieve patient data for tasks that have a `patientId`
      const tasks = await Promise.all(
        taskDocs.map(async (doc) => {
          const task = {
            id: doc.id,
            ...(doc.data() as TaskDocument),
          };

          let patientData = null;

          if (task.patientId) {
            const patientRef = admin
              .firestore()
              .collection("users")
              .doc(userId)
              .collection("patients")
              .doc(task.patientId);

            const patientDoc = await patientRef.get();

            if (patientDoc.exists) {
              patientData = {
                id: patientDoc.id,
                ...patientDoc.data(),
              };
            }
          }

          return {
            patient: patientData,
            ...task,
          };
        })
      );

      tasksWithPatientData = tasks;
    }

    /* const isPageNumberProvided = !isNaN(data.pageNumber);

      if (!isPageNumberProvided) {
        const totalCountSnapshot = await admin
          .firestore()
          .collection("tasks")
          .count()
          .get();
        const totalCount = totalCountSnapshot.data().count;
        return {tasks, totalCount};
      } */

    const totalCountSnapshot = await totalCountQuery.get();
    const totalCount = totalCountSnapshot.data().count;

    return {tasks: tasksWithPatientData, totalCount};
  } catch (error) {
    console.error("Error fetching paginated tasks:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to fetch paginated completed tasks."
    );
  }
});

export const deleteDraftTasks = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "unauthenticated user.");
  }
  try {
    const userId = context.auth.uid;
    const {taskId} = data;
    if (!taskId) {
      throw new functions.https.HttpsError("invalid-argument", "Invalid arguments provided.");
    }
    const taskRef = admin.firestore().collection("tasks").doc(taskId);
    const docSnapshot = await taskRef.get();
    if (!docSnapshot.exists) {
      throw new functions.https.HttpsError("not-found", "Task not found.");
    }
    const taskData = docSnapshot.data();
    if (!taskData || taskData.createdBy !== userId || taskData.status !== "Draft") {
      throw new functions.https.HttpsError(
        "permission-denied",
        "You do not have permission to delete this task."
      );
    }
    await taskRef.delete();
    return {success: true, message: "Task deleted successfully."};
  } catch (error) {
    console.error("Error deleting template:", error);
    throw new functions.https.HttpsError("internal", "Failed to delete task.");
  }
});

export const changePatientFromTask = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "unauthenticated user.");
  }

  try {
    const {taskId, patientId} = data;

    const taskRef = admin.firestore().collection("tasks").doc(taskId);
    const taskSnapshot = await taskRef.get();

    if (!taskSnapshot.exists) {
      throw new functions.https.HttpsError("not-found", "Task not found.");
    }

    const taskData: TaskDocument = taskSnapshot.data() as TaskDocument;

    if (!taskData || taskData.createdBy !== context.auth.uid) {
      throw new functions.https.HttpsError(
        "permission-denied",
        "You do not have permission to perform this action."
      );
    }
    if (
      taskData.status !== TaskStatus.OPEN &&
      taskData.status !== TaskStatus.DRAFT &&
      taskData.status !== TaskStatus.READY
    ) {
      throw new functions.https.HttpsError(
        "unavailable",
        "You can not perform this action at the moment."
      );
    }
    const updateObject = {
      patientId: patientId === null ? null : patientId ? patientId : taskData.patientId,
      updatedAt: FieldValue.serverTimestamp(),
    };

    await taskRef.update(updateObject);

    let patientData;
    if (patientId) {
      const patientRef = admin
        .firestore()
        .collection("users")
        .doc(context.auth.uid)
        .collection("patients")
        .doc(patientId);
      const patientDoc = await patientRef.get();
      patientData = patientDoc.data();
    }

    const response = {
      taskId,
      patient: patientData,
    };

    return response;
  } catch (error) {
    console.error("Error deleting template:", error);
    throw new functions.https.HttpsError("internal", "Failed to change patient from task.");
  }
});

const callOpenAIApi = async (content: string, isFormatting: boolean): Promise<string | null> => {
  try {
    const openAiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: isFormatting ? "gpt-3.5-turbo" : "gpt-4o",
        messages: [
          {role: "user", content},
        ],
      }),
    });

    const openAiData = await openAiResponse.json();
    const response = openAiData.choices[0].message.content;
    return response;
  } catch (error) {
    console.error("Error calling OpenAI API:", error);
    return null;
  }
};


