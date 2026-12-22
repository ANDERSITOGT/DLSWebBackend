import { requireRole } from "../../core/middlewares/roles";

export const soloCosechas = requireRole("ADMIN", "COSECHA");
