import {FieldValue} from "firebase-admin/firestore";
import {logger} from "firebase-functions/v1";
import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import {NotificationStatus, SectionStatus, TaskStatus} from "./enum";
import sgMail from "@sendgrid/mail";

interface Section {
  id: string;
  title: string;
  audioLink: string;
  status: SectionStatus;
  transcription: string;
  duration: number;
  sectionIndex: number;
}
export const processTranscriptionTask = functions.https.onRequest(async (req, res) => {
  const deepgramResult = req.body;
  console.log("Processing queued transcription...");

  const extraRaw = deepgramResult.metadata.extra;

  if (!extraRaw) {
    logger.error("Missing extra in Deepgram metadata.", deepgramResult.metadata);
    res.status(400).send("Bad Request: Missing metadata");
    return;
  }
  console.log("metadata: //////////////////++++++++++++++++/", extraRaw);
  const metadata = {
    sectionId: extraRaw.sectionId,
    taskId: extraRaw.taskId,
  };
  console.log("metadata: ///////////////////", metadata);
  if (!metadata.taskId || !metadata.sectionId) {
    logger.error("Missing taskId or sectionId in parsed metadata.", metadata);
    res.status(400).send("Bad Request: Missing required metadata fields");
    return;
  }

  if (!deepgramResult.results) {
    logger.warn(`Deepgram result not final or missing results for task ${metadata.taskId}. Skipping.`, deepgramResult);
    res.status(200).send("OK - No final transcription results found in payload");
    return;
  }

  const taskDocRef = admin.firestore().collection("tasks").doc(metadata.taskId);

  try {
    // 2. Extract transcription text
    const transcription = deepgramResult.results?.channels?.[0]?.alternatives?.[0]?.transcript || "";
    console.log("Transcription received from Deepgram://////////////////////", transcription);
    if (!transcription) {
      logger.warn(`Transcription field was empty for task ${metadata.taskId}, section ${metadata.sectionId}.`);
      // If transcription is empty, we still update the section status to READY with an empty string
    }

    logger.info(`Received transcription for task ${metadata.taskId}, section ${metadata.sectionId}. Transcription length: ${transcription.length}`);

    const taskSnapshot = await taskDocRef.get();
    if (!taskSnapshot.exists) {
      logger.error(`Task ${metadata.taskId} does not exist.`);
      res.status(404).send("Task Not Found");
      return;
    }

    const taskData = taskSnapshot.data();
    const sections = taskData?.sections || [];

    const sectionToUpdateIndex = await sections.findIndex(
      (section: Section) => section.id === metadata.sectionId
    );

    if (sectionToUpdateIndex === -1) {
      logger.error(`Section ${metadata.sectionId} not found in task ${metadata.taskId}.`);
      res.status(404).send("Section Not Found");
      return;
    }

    let rawTranscription = transcription.trim().replace(/\s+/g, " ");
    console.log("Raw Transcription after trimming spaces://////////////////////", rawTranscription);

    // Basic capitalization/punctuation formatting
    rawTranscription =
      rawTranscription.charAt(0).toUpperCase() + rawTranscription.slice(1);
    rawTranscription = rawTranscription
      .replace(/\s+([,.?])/g, "$1")
      .replace(/([,.?])(\S)/g, "$1 $2");
    rawTranscription = rawTranscription.replace(/ ([.])/g, ".");
    rawTranscription = rawTranscription.replace(
      /([.?\n])\s*(\w)/g,
      (_match: unknown, p1: string, p2: string) => p1 + " " + p2.toUpperCase()
    );
    rawTranscription = rawTranscription.replace(
      /(\n)\s*(\w)/g,
      (_match: unknown, p1: unknown, p2: string) => p1 + p2.toUpperCase()
    );
    if (!/[.?!]$/.test(rawTranscription)) {
      rawTranscription += ".";
    }
    const formattedTranscription = rawTranscription.trim();
    console.log("Formatted Transcription after basic formatting://////////////////////", formattedTranscription);
    const formattingPrompt = `Correct punctuation and format for following text: ${formattedTranscription}`;
    const formattedTranscriptionWithOpenAI = await callOpenAIApi(formattingPrompt, true);
    console.log("Formatted Transcription after OpenAI formatting://////////////////////", formattedTranscriptionWithOpenAI);
    // Update the section status and transcription
    sections[sectionToUpdateIndex].transcription = formattedTranscriptionWithOpenAI;
    sections[sectionToUpdateIndex].status = SectionStatus.READY;
    console.log("Updated sections array: :>>>>>>>>>>>>>>>>>>>>>>>>>>", sectionToUpdateIndex, sections);

    const allSectionsReady = await sections.every(
      (section: Section) => section.status === SectionStatus.READY
    );
    console.log("All sections ready status: //////////////////////", allSectionsReady);
    let newTaskStatus = taskData?.status;
    if (allSectionsReady) {
      newTaskStatus = TaskStatus.READY;
    }
    console.log("New Task Status: /////////////////////pppppppppppp/", newTaskStatus);
    await taskDocRef.update({
      sections: sections,
      status: newTaskStatus,
      updatedAt: FieldValue.serverTimestamp(),
    });
    console.log("Task and section updated successfully in Firestore.//////////////////////");
    if (newTaskStatus === TaskStatus.READY) {
      logger.info(`Transcription process completed for task ${metadata.taskId}. Starting post-processing.`);

      const fullTranscription = sections
        .map((section: Section) => section.transcription)
        .join(" ");
      console.log("Full Transcription for all sections: //////////////////////", fullTranscription);
      console.log("Task Data: //////////////////////", taskData);
      // Handle Comprehension (SOAP Note)
      if (taskData?.comprehensionStatus == true) {
        const comprehensionPrompt = `Do not include any extra information, only answer. Create a SOAP note for patient encounter from this audio transcription: ${fullTranscription}`;
        const soapNote = await callOpenAIApi(comprehensionPrompt, false);

        await taskDocRef.update({
          Comprehension: soapNote,
        });
      }

      // Handle Superbill
      if (taskData?.superBillStatus == true) {
        const superbillPrompt = `Create a super bill for patient encounter, maximize revenue while maintaining consensus from this audio transcription: ${fullTranscription}`;
        const superBillNote = await callOpenAIApi(superbillPrompt, false);

        await taskDocRef.update({
          superbill: superBillNote,
        });
      }

      // Handle Notification (Replicating logic)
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

    logger.info(`Task ${metadata.taskId} updated successfully. New status: ${newTaskStatus}`);
    res.status(200).send("OK");
    return;
  } catch (error) {
    logger.error(`Error processing webhook for task ${metadata.taskId}:`, error);
    res.status(500).send("Internal Server Error");
    return;
  }

  res.status(200).send("Processing complete");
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
