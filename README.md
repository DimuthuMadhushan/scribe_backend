# Firebase Cloud Functions Setup

To set up Firebase Cloud Functions for your project, follow these steps:

### Prerequisites

Make sure you have the following installed:
- Node.js (version 10 or 12 or higher)
- npm (Node Package Manager)
- Firebase CLI


### Installation and Setup
**Please ensure that you replace your environment variables and project name inside the `.firebaserc` file.**

1. **Install dependencies:**

   Run the following command in both the `functions` folder and the root directory to install the necessary dependencies.

   ```
   npm install
   ```

2. **Login to Firebase:**

   Login to your Firebase account using the Firebase CLI. This command will open a browser window for you to authenticate with your Firebase account.

   ```
   npx firebase-tools login
   ```
3. **Add `.firebaserc` file:**

   In your project's root directory (where the README.md file typically resides), create a new file (if it does not exist) named `.firebaserc` and paste the following code:

   ```
   {
      "projects": {
         "default": "project-id" //replace this with your project id
      }
   }
   ```
   **Important**: _Replace "`your-project-id`" with the actual project ID you obtained from the Firebase console after creating your project._

4. **Add Environment Variables:**

   In your project's `functions` directory, create a `.env` file. Use the `tmp.env` file as a template and replace the placeholder values with your actual environment variables.

   **Important***: _Never commit the `.env` file to version control. Ensure it's listed in your `.gitignore` file._


5. **Start Firebase Emulators:**

   Use the Firebase emulators to run your functions locally. This command will start the emulators. Navigate into the functions folder and then run the below command.

   ```
   npm run serve
   ```

   **Note**: You can customize the functions settings,emulator settings and storage rules in the `firebase.json` file at the root of your project.

6. **Kill Ports (if needed):**

   If the emulators fail to start because the necessary ports are already in use, you can free the ports with the following command:

   ```
   npx kill-port <port_number>
   ```
7. **Deploy functions:**

   cd into the function folder and run the following command:

   ```
   npm run deploy
   ```
   if you encounter any format errors when deploying, please run the following command within the function folder:
   ```
   npx eslint . --fix
   ```

**Important**: The `storage.rules` file is for local development only. To modify production storage rules, use the Firebase Console.

### Register User
**Use the following cURL command to register a user:**

```
curl --request POST \
  --url {USER_REGISTER_URL} \
  --header 'Content-Type: application/json' \
  --header 'app-token: {APP_TOKEN}' \
  --data '{
        "fullName": "Test User",   
        "email": "test@example.com",
        "password": "password",
        "phoneNumber": "+1234567890",
        "company": "company name",
        "roleType": "pro"
}'
```
Replace `{APP_TOKEN}` with your actual application token and `{USER_REGISTER_URL}` with the correct registration endpoint.

Note:

- Ensure that you're using a secure connection (HTTPS) when sending sensitive data like passwords.
- The roleType field is set to "pro" in this example. Adjust as needed based on your application's user roles.
- Modify the sample data (name, email, password, etc.) according to your testing requirements.

## Brief Explanation

- **npm install**: This command installs the dependencies listed in the `package.json` file. Running this in both the root and `functions` folder ensures all necessary packages for the project and cloud functions are installed.
- **npx firebase-tools login**: This command logs you into your Firebase account via the Firebase CLI, enabling you to manage and deploy Firebase services.
- The `.firebaserc` file tells the Firebase CLI (command-line interface) which Firebase project you want to work with by default. This simplifies running Firebase commands without needing to specify the project ID each time.
- **npm run serve**: This command starts the Firebase emulators for Authentication, Firestore, Realtime Database, and other Firebase services, allowing you to test your functions locally before deploying.
- **npx kill-port**: If the emulators cannot start due to occupied ports, this command will free up the specified ports so you can restart the emulators without conflicts.
- **npm run deploy**: This command deploy the cloud functions you have written to the firebase.


For more detailed information, refer to the [official Firebase documentation](https://firebase.google.com/docs/functions).


