import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { initEnrollment, invite, requestEnrollment } from "../apps/admin-api/src/vpn/invitations";

test("la simulación caduca, consume invitaciones una vez y conserva el estado solicitado", () => {
  const database = new DatabaseSync(":memory:");
  try {
    initEnrollment(database);
    const input = { label: "Dispositivo de prueba", publicKey: Buffer.alloc(32, 1).toString("base64") };
    const expired = invite(database, 1);
    expect(() =>
      requestEnrollment(database, { ...input, invitation: expired.token }, expired.expires),
    ).toThrow();
    const valid = invite(database, 100);
    expect(requestEnrollment(database, { ...input, invitation: valid.token }, 101)).toMatchObject({
      state: "requested",
    });
    expect(() => requestEnrollment(database, { ...input, invitation: valid.token }, 102)).toThrow();
    expect(
      database.prepare("SELECT consumed FROM vpn_invitation WHERE consumed IS NOT NULL").all(),
    ).toHaveLength(1);
    expect(
      database
        .prepare("SELECT digest FROM vpn_invitation")
        .all()
        .map((row) => row.digest),
    ).not.toContain(valid.token);
  } finally {
    database.close();
  }
});
