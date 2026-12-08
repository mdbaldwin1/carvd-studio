import { Inject, Injectable } from "@nestjs/common";
import { createPrivateKey, sign } from "node:crypto";
import { Configuration } from "../config/configuration";
import {
  LicenseSecurityError,
  type LicenseCertificateHeader,
  type LicenseCertificatePayload,
} from "../licensing/contracts/license.contracts";

@Injectable()
export class CertificateService {
  constructor(
    @Inject(Configuration) private readonly configuration: Configuration,
  ) {}

  signCertificate(payload: LicenseCertificatePayload): string {
    if (payload.version !== 1)
      throw new LicenseSecurityError("invalid_certificate");
    const header: LicenseCertificateHeader = {
      alg: "EdDSA",
      typ: "carvd-license",
      kid: this.configuration.signingKeyId,
    };
    const privateKey = this.configuration.signingPrivateKey;
    try {
      const key = createPrivateKey(privateKey);
      if (key.asymmetricKeyType !== "ed25519")
        throw new LicenseSecurityError("internal_error");
      const input = `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
      const signature = sign(null, Buffer.from(input), key).toString(
        "base64url",
      );
      return `${input}.${signature}`;
    } catch {
      throw new LicenseSecurityError("internal_error");
    }
  }
}
