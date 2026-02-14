import * as functions from "firebase-functions";
import * as logger from "firebase-functions/logger";
import * as admin from "firebase-admin";
import {v4 as uuidv4} from "uuid";
import sgMail from "@sendgrid/mail";
import {FieldValue} from "firebase-admin/firestore";
import cors from "cors";
import {RoleType} from "./enum";
const corsMiddleware = cors({origin: true});

export const registerUser = functions.https.onRequest((request, response) => {
  if (request.method !== "POST") {
    response.status(405).send("Method Not Allowed");
    return;
  }

  const appToken = request.headers["app-token"];

  const secretGuid = process.env.APP_TOKEN_SECRET;
  if (!appToken || appToken !== secretGuid) {
    response.status(403).send("Invalid token");
    return;
  }

  const registerNewUser = async () => {
    try {
      const {
        fullName,
        email,
        password,
        phoneNumber,
        company,
        roleType,
      } = request.body;

      const emailRegex =
                /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
      if (!emailRegex.test(email)) {
        response.status(400).send("Invalid email format");
        return;
      }

      const passwordRegex = /^.{8,}$/;

      if (!passwordRegex.test(password)) {
        response.status(400).send("Weak Password");
        return;
      }

      if (!roleType) {
        response.status(400).send("User role is required");
        return;
      }

      if (
        roleType !== RoleType.ADMIN &&
                roleType !== RoleType.PRO &&
                roleType !== RoleType.STANDARD
      ) {
        response.status(400).send("Invalid role type");
        return;
      }

      const userRecord = await admin.auth().createUser({
        email,
        password,
        displayName: fullName,
      });

      logger.info("User record: ", userRecord);

      await admin
        .firestore()
        .collection("users")
        .doc(userRecord.uid)
        .set({phoneNumber, company, roleType});

      // create default SOAP template
      const title = "SOAP";
      const sections = ["Subjective", "Objective", "Assessment", "Plan"];

      await admin.firestore().collection("templates").add({
        title,
        sections,
        createdBy: userRecord.uid,
        createdAt: FieldValue.serverTimestamp(),
      });
      // sendCredentialsByEmail(email, password);
      sgMail.setApiKey(process.env.SENDGRID_API_KEY!);
      const msg = {
        to: email,
        bcc: process.env.BCC_EMAIL!,
        from: process.env.SENDGRID_SENDER_EMAIL!,
        subject: "Welcome to ScribeJoy",
        text: `
                      Hello,
                      Welcome to ScribeJoy.
                  
                      We are sending this email to inform you that your ScribeJoy account has been successfully created and a representative has been assigned.
                  
                      Should you need any assistance in setup or have any questions, please reach out to us at support@scribejoy.com.
                  
                      Here is your ScribeJoy account:
                      Login Email: ${email}
                      Password: ${password}
                  
                      ScribeJoy supports 2 ways to send your audio files for transcription:
                      1. Upload audio files for transcription via app.scribejoy.com
                      2. Use our mobile app, available on the App Store and Play Store.
                  
                      Please note:
                      - Once you upload your audio files, an automatic transcription will be available to you within 15-20 minutes.
                      - Pro users will automatically receive comprehension and a superbill for their charts.
                  
                      Let us know if you need any assistance or have questions.
                  
                      Thank you and welcome again!
                  
                      Cheers,
                      ScribeJoy Accounts Support
                    `,
        html: `
                      <p>Hello,</p>
                      <p>Welcome to <strong>ScribeJoy</strong>.</p>
                      <p>We are sending this email to inform you that your ScribeJoy account has been successfully created and a representative has been assigned.</p>
                      <p>Should you need any assistance in setup or have any questions, please reach out to us at <a href="mailto:support@scribejoy.com">support@scribejoy.com</a>.</p>
                      <p><strong>Here is your ScribeJoy account:</strong></p>
                      <ul>
                        <li>Login Email: ${email}</li>
                        <li>Password: ${password}</li>
                      </ul>
                      <p>ScribeJoy supports 2 ways to send your audio files for transcription:</p>
                      <ol>
                        <li>Upload audio files for transcription via <a href="https://app.scribejoy.com" target="_blank">app.scribejoy.com</a></li>
                        <li>Use our mobile app, available on the <a href="https://www.apple.com/app-store/" target="_blank">App Store</a> and <a href="https://play.google.com/store" target="_blank">Play Store</a>.</li>
                      </ol>
                      <p><strong>Please note:</strong></p>
                      <ul>
                        <li>Once you upload your audio files, an automatic transcription will be available to you within 15-20 minutes.</li>
                        <li>Pro users will automatically receive comprehension and a superbill for their charts.</li>
                      </ul>
                      <p>Let us know if you need any assistance or have questions.</p>
                      <p>Thank you and welcome again!</p>
                      <p>Cheers,<br />ScribeJoy Accounts Support</p>
                    `,
      };
      await sgMail.send(msg);
      response.status(201).send("User registered successfully");
    } catch (error: any) {
      console.error("Error registering user:", error);
      response.status(500).send(error.message);
    }
  };

  registerNewUser();
});

export const getUserDetails = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "unauthenticated user."
    );
  }

  try {
    const userRecord = await admin.auth().getUser(context.auth.uid);

    const userDetails = await admin
      .firestore()
      .collection("users")
      .doc(context.auth.uid)
      .get();

    const response = {
      uid: userRecord.uid,
      fullName: userRecord.displayName,
      email: userRecord.email,
      phoneNumber: userDetails.data()?.phoneNumber || null,
      company: userDetails.data()?.company || null,
      roleType: userDetails.data()?.roleType || null,
      inAppPurchase: userDetails.data()?.originalTransactionId? true : false,
    };

    return response;
  } catch (error) {
    console.error("Error fetching user details:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to fetch user details"
    );
  }
});

export const updateUser = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "unauthenticated user."
    );
  }

  try {
    const {fullName, email, phoneNumber, company} = data;

    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!emailRegex.test(email)) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Invalid email format"
      );
    }
    let existingUserByEmail = null;
    // const existingUserByPhoneNumber = null;
    try {
      existingUserByEmail = await admin.auth().getUserByEmail(email);
    } catch (er) {
      console.log(er);
    }

    /* try {
      existingUserByPhoneNumber = await admin
        .auth()
        .getUserByPhoneNumber(phoneNumber);
    } catch (er) {
      console.log(er);
    } */
    if (
      existingUserByEmail &&
            existingUserByEmail.uid !== context.auth.uid
    ) {
      throw new functions.https.HttpsError(
        "already-exists",
        "Email already in use."
      );
    }

    /* if (
      existingUserByPhoneNumber &&
            existingUserByPhoneNumber.uid !== context.auth.uid
    ) {
      throw new functions.https.HttpsError(
        "already-exists",
        "Phone number already in use."
      );
    } */

    await admin.auth().updateUser(context.auth.uid, {
      displayName: fullName,
      email,
    });

    await admin
      .firestore()
      .collection("users")
      .doc(context.auth.uid)
      .set({company, phoneNumber}, {merge: true});

    const userRecord = await admin.auth().getUser(context.auth.uid);

    const userDetails = await admin
      .firestore()
      .collection("users")
      .doc(context.auth.uid)
      .get();

    const response = {
      uid: userRecord.uid,
      fullName: userRecord.displayName,
      email: userRecord.email,
      phoneNumber: userDetails.data()?.phoneNumber || null,
      company: userDetails.data()?.company || null,
    };

    return response;
  } catch (error) {
    console.error("Error updating user details:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Failed to update user details"
    );
  }
});

export const sendAccountRemovalEmail = functions.https.onRequest(
  async (request, response) => {
    corsMiddleware(request, response, async () => {
      try {
        if (request.method !== "POST") {
          response.status(405).send("Method Not Allowed");
          return;
        }

        const userEmail = request.body.email;

        const emailRegex =
                    /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
        if (!emailRegex.test(userEmail)) {
          response.status(400).send("Invalid email format");
          return;
        }

        const existingUserByEmail = await admin
          .auth()
          .getUserByEmail(userEmail);
        if (!existingUserByEmail || existingUserByEmail.disabled) {
          response
            .status(500)
            .send(
              "There is no user record corresponding to the provided identifier."
            );
          return;
        }

        const token = uuidv4();

        const removalRequestsSnapshot = await admin
          .firestore()
          .collection("accountRemovalRequests")
          .where("userId", "==", existingUserByEmail.uid)
          .limit(1)
          .get();

        let docRef;
        if (!removalRequestsSnapshot.empty) {
          docRef = removalRequestsSnapshot.docs[0].ref;
          await docRef.update({
            token: token,
            createdAt: FieldValue.serverTimestamp(),
          });
        } else {
          docRef = await admin
            .firestore()
            .collection("accountRemovalRequests")
            .add({
              userId: existingUserByEmail.uid,
              userEmail: userEmail,
              token: token,
              createdAt: FieldValue.serverTimestamp(),
            });
        }

        const combinedTokenWithDocId = `${token}_${docRef.id}`;

        const base64CombinedToken = btoa(combinedTokenWithDocId);

        const confirmLink =
                    process.env.ACCOUNT_REMOVAL_LINK + base64CombinedToken;

        sgMail.setApiKey(process.env.SENDGRID_API_KEY!);
        const msg = {
          to: userEmail,
          from: process.env.SENDGRID_SENDER_EMAIL!,
          subject: "Account Removal Confirmation",
          text: "Please confirm your account removal request.",
          html: `
        <p>Please click the following link to confirm your account removal:</p>
        <p><a href="${confirmLink}">Remove Account</a></p>
      `,
        };

        await sgMail.send(msg);

        console.log("Account removal confirmation email sent.");
        response.status(200).send("Email sent successfully");
      } catch (error: any) {
        console.error("Error sending account removal email:", error);
        response.status(500).send(error.message);
      }
    });
  }
);

export const acceptAccountRemoval = functions.https.onRequest(
  async (request, response) => {
    corsMiddleware(request, response, async () => {
      try {
        if (request.method !== "POST") {
          response.status(405).send("Method Not Allowed");
          return;
        }

        const reqToken = request.body.token;

        const [token, docId] = reqToken.split("_");

        const docRef = admin
          .firestore()
          .collection("accountRemovalRequests")
          .doc(docId);
        const docSnapshot = await docRef.get();

        if (!docSnapshot.exists) {
          response.status(404).send("Document not found");
          return;
        }

        const docData = docSnapshot.data();

        if (docData?.token !== token) {
          response.status(403).send("Invalid token");
          return;
        }

        const userId = docData?.userId;
        await admin.auth().updateUser(userId, {disabled: true});

        const userDocRef = admin
          .firestore()
          .collection("users")
          .doc(userId);
        await userDocRef.update({disabled: true});

        await docRef.delete();

        logger.info("User account disabled successfully.");
        response.status(200).send("Account removed successfully");
      } catch (error: any) {
        logger.error("Error processing account removal:", error);
        response.status(500).send(error.message);
      }
    });
  }
);

export const removeAccount = functions.https.onCall(async (data, context) => {
  try {
    if (!context.auth) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "unauthenticated user."
      );
    }

    const existingUser = await admin.auth().getUser(context.auth.uid);
    if (!existingUser || existingUser.disabled) {
      throw new functions.https.HttpsError(
        "not-found",
        "No transactionId found"
      );
    }

    await admin.auth().updateUser(context.auth.uid, {disabled: true});

    const userDocRef = admin
      .firestore()
      .collection("users")
      .doc(context.auth.uid);

    await userDocRef.update({disabled: true});

    logger.info("User account disabled successfully.");
    return {message: "Account removed successfully"};
  } catch (error: any) {
    logger.error("Error processing account removal:", error);
    throw new functions.https.HttpsError(
      "internal",
      error.message || "An unexpected error occurred"
    );
  }
});


