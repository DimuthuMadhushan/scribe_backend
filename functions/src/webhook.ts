/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import {FieldValue} from "firebase-admin/firestore";
import sgMail from "@sendgrid/mail";
import {RoleType} from "./enum";
import Stripe from "stripe";

export const handleStripeWebhook = functions.https.onRequest(
  async (request, response:any) => {
    console.log(request.method + " " + request.url);
    const stripe = new Stripe(process.env.STRIPE_API_KEY ?? "");
    const signature = request.headers["stripe-signature"];
    const endpointSecret = process.env.STRIPE_END_POINT_KEY ?? "";

    let event;
    let subscription;
    try {
      if (!signature) {
        throw new Error("Missing Stripe signature.");
      }
      event = stripe.webhooks.constructEvent(
        request.rawBody,
        signature,
        endpointSecret
      );
    } catch (err) {
      console.log(`Webhook Error : ${err}`);
      return response.status(400).send(`Webhook Error: ${err}`);
    }
    switch (event.type) {
    case "customer.subscription.created": {
      const eventSubscription = event.data.object;
      const subscriptionId = eventSubscription.id;
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      const customerId = subscription.customer;

      const customer = await stripe.customers.retrieve(customerId as string);

      const customerEmail = (customer as Stripe.Customer).email;
      const emailRegex =
                  /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
      if (!customerEmail || !emailRegex.test(customerEmail)) {
        response.status(400).send("Invalid email format");
        return;
      }

      const password = await generatePassword();

      const userRecord = await admin.auth().createUser({
        email: customerEmail,
        password,
      });

      await admin
        .firestore()
        .collection("users")
        .doc(userRecord.uid)
        .set({phoneNumber: "", company: "", subscriptionId, roleType: RoleType.STANDARD, displayName: ""});

      const title = "SOAP";
      const sections = ["Subjective", "Objective", "Assessment", "Plan"];

      await admin.firestore().collection("templates").add({
        title,
        sections,
        createdBy: userRecord.uid,
        createdAt: FieldValue.serverTimestamp(),
      });

      if (userRecord.email !== null) {
        // await sendCredentialsByEmail(customerEmail, password);
        sgMail.setApiKey(process.env.SENDGRID_API_KEY!);
        const msg = {
          to: customerEmail,
          bcc: process.env.BCC_EMAIL!,
          from: process.env.SENDGRID_SENDER_EMAIL!,
          subject: "Welcome to ScribeJoy",
          text: `
                      Hello,
                      Welcome to ScribeJoy.
                  
                      We are sending this email to inform you that your ScribeJoy account has been successfully created and a representative has been assigned.
                  
                      Should you need any assistance in setup or have any questions, please reach out to us at support@scribejoy.com.
                  
                      Here is your ScribeJoy account:
                      Login Email: ${customerEmail}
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
                        <li>Login Email: ${customerEmail}</li>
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
      }

      response.status(201).send("User registered successfully");

      break;
    }

    case "customer.subscription.deleted":
      try {
        subscription = event.data.object;
        await handleSubscriptionDeleted(subscription, true);
      } catch (error: any) {
        response.status(500).send(error.message);
      }
      break;
    case "customer.subscription.paused":
      try {
        subscription = event.data.object;
        await handleSubscriptionDeleted(subscription, true);
      } catch (error: any) {
        response.status(500).send(error.message);
      }
      break;
    case "customer.subscription.resumed":
      try {
        subscription = event.data.object;
        await handleSubscriptionDeleted(subscription, false);
      } catch (error: any) {
        response.status(500).send(error.message);
      }
      break;
    default:
      console.log(`Unhandled event type: ${event.type}`);
    }

    response.status(200).json({received: true});
  }
);

// eslint-disable-next-line require-jsdoc
async function handleSubscriptionDeleted(subscription: Stripe.Subscription, disable: boolean) {
  const {id: subscriptionId} = subscription;

  try {
    const userSnapshot = await admin
      .firestore()
      .collection("users")
      .where("subsCriptionId", "==", subscriptionId)
      .limit(1)
      .get();


    if (userSnapshot.empty) {
      throw new Error("No user found for subscription ID");
    }

    const userDoc = userSnapshot.docs[0];

    await userDoc.ref.update({subscriptionStatus: "canceled"});
    await admin.auth().updateUser(userDoc.id, {disabled: disable});
    const userRecord = await admin.auth().getUser(userDoc.id);
    sendUnsucscribeMessageByEmail(userRecord.email ?? "", disable);
    console.log(`Subscription canceled: ${subscriptionId}`);
  } catch (error) {
    console.error("Error handling subscription.deleted:]");
  }
}

// eslint-disable-next-line require-jsdoc
async function sendUnsucscribeMessageByEmail(
  email: string,
  disabled: boolean,
): Promise<void> {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY!);
  const msg = {
    to: email,
    from: process.env.SENDGRID_SENDER_EMAIL!,
    subject: "Subscription has expired",
    text: `
                      Hello,

                      ${disabled ? "We are sending this email to inform you that your ScribeJoy account has been disabled due to your subscription has expired." : " We are sending this email to inform you that your ScribeJoy account has been enabled."}

                      Please reach out to us at support@scribejoy.com.

                      Thank you and welcome again!

                      Cheers,
                      ScribeJoy Accounts Support
                    `,
    html: `
                      <p>Hello,</p>
                      <p>Welcome to <strong>ScribeJoy</strong>.</p>
                      <p>We are sending this email to inform you that your ScribeJoy account has been disabled due to your subscription has expired.</p>
                      <p>Please reach out to us at <a href="mailto:support@scribejoy.com">support@scribejoy.com</a>.</p>
                      <p>Thank you and welcome again!</p>
                      <p>Cheers,<br />ScribeJoy Accounts Support</p>
                    `,
  };

  await sgMail.send(msg);
}

// eslint-disable-next-line require-jsdoc
async function generatePassword(): Promise<string> {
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
