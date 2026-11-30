import { createAuthClient } from "better-auth/react";
import {
  inferAdditionalFields,
  twoFactorClient,
} from "better-auth/client/plugins";

export const authClient = createAuthClient({
  baseURL: window.location.origin,
  basePath: "/v1/auth",
  fetchOptions: {
    credentials: "same-origin",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  },
  plugins: [
    twoFactorClient(),
    inferAdditionalFields({
      user: {
        role: { type: "string", input: false },
        suspended: { type: "boolean", input: false },
      },
    }),
  ],
});
