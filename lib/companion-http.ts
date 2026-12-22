import {
  authenticateCompanionToken,
  companionTokenFromRequest,
  touchCompanionDevice,
  type CompanionDeviceRecord,
} from "./companion-store";

export async function authenticateCompanionRequest(req: Request): Promise<CompanionDeviceRecord | null> {
  const token = companionTokenFromRequest(req);
  if (!token) return null;
  const device = await authenticateCompanionToken(token);
  if (!device) return null;
  await touchCompanionDevice(device.id).catch(() => undefined);
  return device;
}
