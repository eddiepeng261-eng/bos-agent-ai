import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '../../shared/channels.js';
import { doctorReadSchema, doctorCommandSchema, DoctorOperationError } from '../../shared/doctor.js';
import { doctorWorkflowReadSchema, doctorWorkflowCommandSchema, DoctorWorkflowError } from '../../shared/doctor-workflow.js';
import { applicationFailureResult } from '../diagnostics/application-errors.js';
import type { DoctorService } from './service.js';
import type { DoctorWorkflowService } from './workflow-service.js';

export function registerDoctorIpc(options: { ipc: Pick<IpcMain, 'handle'>; authorize(event: IpcMainInvokeEvent): void;
  service(): DoctorService; workflow(): DoctorWorkflowService }) {
  options.ipc.handle(IPC_CHANNELS.doctorRead, async (event, raw: unknown) => {
    options.authorize(event);
    const parsed = doctorReadSchema.safeParse(raw);
    if (!parsed.success) throw new Error("invalid Doctor read");
    return options.service().read(parsed.data);
  });
  options.ipc.handle(IPC_CHANNELS.doctorCommand, async (event, raw: unknown) => {
    options.authorize(event);
    const parsed = doctorCommandSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, code: "invalid" };
    try { return { ok: true, snapshot: await options.service().execute(parsed.data) }; }
    catch (error) {
      return applicationFailureResult(error, error instanceof DoctorOperationError ? error.code : "unavailable");
    }
  });
  options.ipc.handle(IPC_CHANNELS.doctorWorkflowRead, async (event, raw: unknown) => {
    options.authorize(event);
    const parsed = doctorWorkflowReadSchema.safeParse(raw);
    if (!parsed.success) return { type: "unavailable", code: "invalid" };
    return options.workflow().read(parsed.data);
  });
  options.ipc.handle(IPC_CHANNELS.doctorWorkflowCommand, async (event, raw: unknown) => {
    options.authorize(event);
    const parsed = doctorWorkflowCommandSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, code: "invalid" };
    try { return { ok: true, snapshot: await options.workflow().execute(parsed.data) }; }
    catch (error) {
      return applicationFailureResult(error, error instanceof DoctorWorkflowError ? error.code : "unavailable");
    }
  });
}
