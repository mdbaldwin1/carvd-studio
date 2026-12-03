import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import nodemailer from "nodemailer";
import { Configuration } from "../config/configuration";
const singleAddress =
  /^[^\s@,;<>:"\\()[\]\p{Cc}]+@[^\s@,;<>:"\\()[\]\p{Cc}]+$/u;
export class Undeliverable extends Error {}
@Injectable()
export class DeliveryMail {
  constructor(@Inject(Configuration) private readonly config: Configuration) {}
  prepare() {
    try {
      const { url, from } = this.config.identityMail;
      const parsed = new URL(url);
      if (
        !parsed.hostname ||
        parsed.search ||
        parsed.hash ||
        (parsed.pathname && parsed.pathname !== "/") ||
        !singleAddress.test(from)
      )
        throw new Error();
      const transport = nodemailer.createTransport({
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 465,
        secure: true,
        auth: parsed.username
          ? {
              user: decodeURIComponent(parsed.username),
              pass: decodeURIComponent(parsed.password),
            }
          : undefined,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        logger: false,
        debug: false,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      return async (id: string, to: string, key: string) => {
        if (!singleAddress.test(to)) throw new Undeliverable();
        const messageId = "<" + id + "@carvdstudio.com>";
        try {
          await transport.sendMail({
            from,
            to,
            subject: "Your Carvd Studio license",
            text:
              "Your Carvd Studio license key is\n\n" +
              key +
              "\n\nOpen Carvd Studio and enter this key to activate your license.",
            messageId,
          });
        } catch (error) {
          const smtp = error as {
            command?: unknown;
            responseCode?: number;
          } | null;
          if (
            smtp?.command === "RCPT TO" &&
            smtp.responseCode &&
            smtp.responseCode >= 500 &&
            smtp.responseCode < 600
          )
            throw new Undeliverable();
          throw new Error("delivery_unavailable");
        }
        return messageId;
      };
    } catch {
      throw new ServiceUnavailableException();
    }
  }
}
