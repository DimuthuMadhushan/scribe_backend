import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import sgMail from "@sendgrid/mail";
import {RoleType} from "./enum";
// import jwt from "jsonwebtoken";
import {
  AppStoreServerAPIClient,
  Environment,
  GetTransactionHistoryVersion,
  ReceiptUtility,
  Order,
  ProductType,
  TransactionHistoryRequest,
  SignedDataVerifier,
  JWSTransactionDecodedPayload,
  ResponseBodyV2DecodedPayload,
} from "@apple/app-store-server-library";
import fs from "fs";
import path from "path";

const issuerId = "b00c0da6-cf3e-4e99-abee-a8eebab793ce";
const keyId = "6P3T44JYA9";
const bundleId = "com.scribejoy.scribe";
const filePath = "./SubscriptionKey_6P3T44JYA9.p8";
const encodedKey = fs.readFileSync(filePath!, "utf8");
const environment = Environment.SANDBOX;
const appAppleId = 6599854323;
const appleRootCAs: Buffer[] = loadRootCAs();
const enableOnlineChecks = true;

/* export const validateEmail = functions.https.onRequest(
  async (request, response) => {
    if (request.method !== "POST") {
      response.status(405).send("Method not allowed");
      return;
    }
    console.log("req body", request.body);
    const {email} = request.body.data;

    const appToken = request.headers["app-token"];

    const secretGuid = process.env.APP_TOKEN_SECRET;

    if (!appToken || appToken !== secretGuid) {
      response.status(403).send("Invalid token");
      return;
    }

    try {
      const existingUser = await admin
        .auth()
        .getUserByEmail(email)
        .catch((error) => {
          if (error.code === "auth/user-not-found") {
            return null;
          } else {
            throw error;
          }
        });

      if (existingUser) {
        response.status(400).send(`Email ${email} already in use`);
      } else {
        response.status(200).send(`Email ${email} is available`);
      }
    } catch (error: any) {
      console.error("Error validating email:", error);
      response
        .status(500)
        .send("An error occurred while processing your request");
    }
  }
); */

export const validateUser = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "unauthenticated user."
    );
  }

  try {
    // const userRecord = await admin.auth().getUser(context.auth.uid);

    const userDetails = await admin
      .firestore()
      .collection("users")
      .doc(context.auth.uid)
      .get();

    if (!userDetails.exists) {
      console.log("return false user details not found");
      return {isUser: false, isValidate: false, inAppPurchase: false};
    } else {
      if (userDetails.data()?.roleType) {
        console.log("return true role type found");
        return {
          isUser: true,
          isValidate: true,
          inAppPurchase: userDetails.data()?.originalTransactionId ?
            true :
            false,
        };
      } else {
        console.log("return false role type not found");
        return {isUser: true, isValidate: false, inAppPurchase: false};
      }
    }
  } catch (error: any) {
    console.error("Error validating user:", error);
    throw new functions.https.HttpsError(
      "internal",
      "Error validating user"
    );
  }
});

export const registerUserOnPurchase = functions.https.onCall(
  async (data, context) => {
    /* if (request.method !== "POST") {
            response.status(405).send("Method Not Allowed");
            return;
        }

        const appToken = request.headers["app-token"];

        const secretGuid = process.env.APP_TOKEN_SECRET;

        if (!appToken || appToken !== secretGuid) {
            response.status(403).send("Invalid token");
            return;
        } */
    if (!context.auth) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "unauthenticated user."
      );
    }

    const {email, roleType, receipt} = data;

    try {
      if (!receipt) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Receipt is required"
        );
      }

      if (
        roleType !== RoleType.ADMIN &&
                roleType !== RoleType.PRO &&
                roleType !== RoleType.STANDARD
      ) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Invalid role type"
        );
      }
      console.log("receipt: ", receipt);

      const client = new AppStoreServerAPIClient(
        encodedKey,
                keyId!,
                issuerId!,
                bundleId!,
                environment
      );

      const appReceipt = receipt;
      const receiptUtil = new ReceiptUtility();

      const transactionId =
                receiptUtil.extractTransactionIdFromAppReceipt(appReceipt);

      console.log("transactionId: ", transactionId);

      if (transactionId != null) {
        const transactionHistoryRequest: TransactionHistoryRequest = {
          sort: Order.DESCENDING,
          revoked: false,
          productTypes: [ProductType.AUTO_RENEWABLE],
        };
        const res = await client.getTransactionHistory(
          transactionId,
          null,
          transactionHistoryRequest,
          GetTransactionHistoryVersion.V2
        );

        if (
          res.signedTransactions &&
                    res.signedTransactions.length > 0
        ) {
          const latestTransaction = res.signedTransactions[0];
          console.log("Latest transaction:", latestTransaction);

          const verifier = new SignedDataVerifier(
            appleRootCAs,
            enableOnlineChecks,
            environment,
                        bundleId!,
                        appAppleId
          );
          const verifiedNotification =
                        await verifier.verifyAndDecodeTransaction(
                          latestTransaction
                        );
          console.log("verifiedNotification", verifiedNotification);

          const userDocRef = await admin
            .firestore()
            .collection("users")
            .where(
              "originalTransactionId",
              "==",
              verifiedNotification.originalTransactionId
            )
            .where(
              "productId",
              "==",
              verifiedNotification.productId
            )
            .limit(1)
            .get();

          if (userDocRef.empty) {
            console.log(" user record is empty. creating account");

            await admin
              .firestore()
              .collection("users")
              .doc(context.auth.uid)
              .set({
                roleType,
                originalTransactionId:
                                    verifiedNotification.originalTransactionId,
                productId: verifiedNotification.productId,
                originalPurchaseDate:
                                    verifiedNotification.originalPurchaseDate,
                expiresDate: verifiedNotification.expiresDate,
              });

            if (email !== "") {
              console.log("generating password");

              const password = generatePassword();

              await admin.auth().updateUser(context.auth.uid, {
                password,
              });
              console.log("sending email");
              await sendCredentialsByEmail(email, password);
            }

            return {message: "User account created successfully"};
          } else {
            console.error(
              "You have already purchased this package!"
            );
            throw new functions.https.HttpsError(
              "already-exists",
              "You have already purchased this package!"
            );
          }
        } else {
          console.log("No transactions found");
          throw new functions.https.HttpsError(
            "not-found",
            "No transactions found"
          );
        }
      } else {
        throw new functions.https.HttpsError(
          "not-found",
          "No transactionId found"
        );
      }
    } catch (error: any) {
      console.error(error);
      throw new functions.https.HttpsError(
        "internal",
        error.message || "An unexpected error occurred"
      );
    }
  }
);

export const handleApplePurchaseNotification = functions.https.onRequest(
  async (request, response) => {
    if (request.method !== "POST") {
      response.status(405).send("Method Not Allowed");
      return;
    }

    console.log("request body: ", request.body);

    const signedPayload = request.body.signedPayload;

    if (!signedPayload) {
      response.status(400).send("Missing signed payload");
      return;
    }

    try {
      const verifier = new SignedDataVerifier(
        appleRootCAs,
        enableOnlineChecks,
        environment,
                bundleId!,
                appAppleId
      );
      const verifiedNotification =
                await verifier.verifyAndDecodeNotification(signedPayload);

      if (
        !verifiedNotification.data ||
                !verifiedNotification.data.signedTransactionInfo
      ) {
        response.status(400).send("Invalid signed transaction info");
        return;
      }

      const decodedSignedTransactionInfo =
                await verifier.verifyAndDecodeTransaction(
                  verifiedNotification.data.signedTransactionInfo
                );

      console.log("Decoded notification: ", verifiedNotification);
      console.log(
        "Decoded signed transaction info: ",
        decodedSignedTransactionInfo
      );

      const notificationType = verifiedNotification.notificationType;

      switch (notificationType) {
      case "DID_RENEW":
        await handleRenewal(decodedSignedTransactionInfo);
        break;
      case "EXPIRED":
      case "DID_FAIL_TO_RENEW":
        await handleExpiredOrFailedRenewal(
          decodedSignedTransactionInfo
        );
        break;
      case "DID_CHANGE_RENEWAL_PREF":
        await handleChangePackage(
          decodedSignedTransactionInfo,
          verifiedNotification
        );
        break;
      default:
        console.log(
          "Unhandled notification type:",
          notificationType
        );
      }

      response.status(200).send("Notification processed successfully");
    } catch (error: any) {
      console.error("Error processing notification:", error);
      response
        .status(400)
        .send(`Error processing notification: ${error.message}`);
    }
  }
);

// eslint-disable-next-line require-jsdoc
function generatePassword(): string {
  const alphanumeric = "abcdefghjkmnpqrstuvwxyz123456789";
  const specialChars = "!@#$%&*";
  const length = Math.floor(Math.random() * 4) + 9;
  let password = "";

  password += specialChars.charAt(
    Math.floor(Math.random() * specialChars.length)
  );

  for (let i = 1; i < length; i++) {
    password += alphanumeric.charAt(
      Math.floor(Math.random() * alphanumeric.length)
    );
  }

  password = password
    .split("")
    .sort(() => 0.5 - Math.random())
    .join("");

  return password;
}

// eslint-disable-next-line require-jsdoc
async function sendCredentialsByEmail(
  email: string,
  password: string
): Promise<void> {
  try {
    sgMail.setApiKey(process.env.SENDGRID_API_KEY!);
    const msg = {
      to: email,
      from: process.env.SENDGRID_SENDER_EMAIL!,
      subject: "Your SribeJoy Account Credentials",
      text: `Your email: ${email}\nYour password: ${password}`,
      html: `Your email: ${email}\nYour password: ${password}`,
    };

    await sgMail.send(msg);

    console.log("Email sent successfully");
  } catch (error) {
    console.error("Error sending email:", error);
  }
}

// eslint-disable-next-line require-jsdoc
async function handleExpiredOrFailedRenewal(
  signedPayload: JWSTransactionDecodedPayload
) {
  try {
    const userDocRef = admin
      .firestore()
      .collection("users")
      .where(
        "originalTransactionId",
        "==",
        signedPayload.originalTransactionId
      )
      .where("productId", "==", signedPayload.productId)
      .limit(1);
    const querySnapshot = await userDocRef.get();

    if (querySnapshot.empty) {
      console.log("No matching user found");
      return;
    }

    const userId = querySnapshot.docs[0].id;
    const userDoc = querySnapshot.docs[0];

    await admin.auth().updateUser(userId, {disabled: true});
    await userDoc.ref.update({
      disabled: true,
      originalPurchaseDate: signedPayload.originalPurchaseDate,
      expiresDate: signedPayload.expiresDate,
      transactionReason: signedPayload.transactionReason,
    });

    console.log("User account disabled and document updated");
  } catch (error) {
    console.error("Error handling expired or failed renewal:", error);
  }
}

// eslint-disable-next-line require-jsdoc
async function handleRenewal(signedPayload: JWSTransactionDecodedPayload) {
  try {
    const userDocRef = admin
      .firestore()
      .collection("users")
      .where(
        "originalTransactionId",
        "==",
        signedPayload.originalTransactionId
      )
      .where("productId", "==", signedPayload.productId)
      .limit(1);
    const querySnapshot = await userDocRef.get();

    if (querySnapshot.empty) {
      console.log("No matching user found");
      return;
    }

    const userDoc = querySnapshot.docs[0];

    await userDoc.ref.update({
      expiresDate: signedPayload.expiresDate,
      transactionReason: signedPayload.transactionReason,
    });

    console.log("User document updated for handleRenewal");
  } catch (error) {
    console.error("Error handling renewal:", error);
  }
}

// eslint-disable-next-line require-jsdoc
async function handleChangePackage(
  signedPayload: JWSTransactionDecodedPayload,
  verifiedNotification: ResponseBodyV2DecodedPayload
) {
  try {
    const userDocRef = admin
      .firestore()
      .collection("users")
      .where(
        "originalTransactionId",
        "==",
        signedPayload.originalTransactionId
      )
      .where("productId", "==", signedPayload.productId)
      .limit(1);
    const querySnapshot = await userDocRef.get();

    if (querySnapshot.empty) {
      console.log("No matching user found");
      return;
    }

    const userDoc = querySnapshot.docs[0];

    if (verifiedNotification.subtype) {
      console.log("notification subtype: ", verifiedNotification.subtype);
      if (verifiedNotification.subtype === "DOWNGRADE") {
        await userDoc.ref.update({
          roleType: RoleType.PRO,
          expiresDate: signedPayload.expiresDate,
          transactionReason: signedPayload.transactionReason,
        });
      }
    } else {
      console.log("no notification subtype available");
      await userDoc.ref.update({
        roleType: RoleType.STANDARD,
        expiresDate: signedPayload.expiresDate,
        transactionReason: signedPayload.transactionReason,
      });
    }

    console.log("User document updated for handleChangePackage");
  } catch (error) {
    console.error("Error handling renewal:", error);
  }
}

// eslint-disable-next-line require-jsdoc
function loadRootCAs() {
  const rootCAs = [
    "../certificates/AppleIncRootCertificate.cer",
    "../certificates/AppleComputerRootCertificate.cer",
    "../certificates/AppleRootCA-G2.cer",
    "../certificates/AppleRootCA-G3.cer",
  ];

  return rootCAs.map((caFile) => {
    const caPath = path.join(__dirname, caFile);
    return fs.readFileSync(caPath);
  });
}
