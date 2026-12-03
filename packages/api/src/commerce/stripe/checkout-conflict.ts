import { ConflictException } from "@nestjs/common";
export class CheckoutConflict extends ConflictException {
  constructor(readonly action: "observe" | "restart") {
    super();
  }
}
