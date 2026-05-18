import { Router } from "express";
import { getBranchKitchenConfig, putBranchKitchenConfig } from "./kitchens";

const router = Router();

router.get("/", getBranchKitchenConfig);
router.put("/", putBranchKitchenConfig);

export const kitchenConfigRouter = router;
