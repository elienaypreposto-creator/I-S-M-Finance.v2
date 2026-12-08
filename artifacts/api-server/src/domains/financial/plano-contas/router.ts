import { Router } from "express";
import { withPermission } from "../../../middlewares/withPermission";
import { validateBody } from "../../../middlewares/validate";
import { asyncHandler } from "../../../utils/async-handler";
import { successResponse } from "../../../utils/response";
import { planoContasService } from "./plano-contas.service";
import { requireTenant } from "../../../lib/tenant-scope";
import {
  type CreatePlanoContaBody,
  type OrdemCategoriasBody,
  type UpdatePlanoContaBody,
  createPlanoContaBodySchema,
  ordemCategoriasBodySchema,
  planoContaIdParamSchema,
  updatePlanoContaBodySchema,
} from "./schemas";

const router = Router();

router.get(
  "/plano-contas",
  asyncHandler(async (req, res) => {
    const items = await planoContasService.list(requireTenant(req).empresaId);
    return successResponse(res, items);
  }),
);

router.post(
  "/plano-contas",
  withPermission("configuracoes:plano-contas:criar"),
  validateBody(createPlanoContaBodySchema),
  asyncHandler(async (req, res) => {
    const item = await planoContasService.create(requireTenant(req).empresaId, req.body as CreatePlanoContaBody);
    return successResponse(res, item, null, 201);
  }),
);

// Antes de "/plano-contas/:id", senão "ordem-categorias" cairia como id.
router.put(
  "/plano-contas/ordem-categorias",
  withPermission("configuracoes:plano-contas:editar"),
  validateBody(ordemCategoriasBodySchema),
  asyncHandler(async (req, res) => {
    const items = await planoContasService.reordenarCategorias(
      requireTenant(req).empresaId,
      req.body as OrdemCategoriasBody,
    );
    return successResponse(res, items);
  }),
);

router.put(
  "/plano-contas/:id",
  withPermission("configuracoes:plano-contas:editar"),
  validateBody(updatePlanoContaBodySchema),
  asyncHandler(async (req, res) => {
    const { id } = planoContaIdParamSchema.parse(req.params);
    const item = await planoContasService.update(requireTenant(req).empresaId, id, req.body as UpdatePlanoContaBody);
    return successResponse(res, item);
  }),
);

router.delete(
  "/plano-contas/:id",
  withPermission("configuracoes:plano-contas:deletar"),
  asyncHandler(async (req, res) => {
    const { id } = planoContaIdParamSchema.parse(req.params);
    const result = await planoContasService.remove(requireTenant(req).empresaId, id);
    return successResponse(res, result);
  }),
);

export default router;
