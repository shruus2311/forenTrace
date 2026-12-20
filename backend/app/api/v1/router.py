from fastapi import APIRouter, Depends
from app.auth import require_user, router as auth_router
from app.api.v1.evidence import router as evidence_router
from app.api.v1.custody import router as custody_router
from app.api.v1.investigation import router as investigation_router

api_v1_router = APIRouter()
api_v1_router.include_router(auth_router)
api_v1_router.include_router(evidence_router, dependencies=[Depends(require_user)])
api_v1_router.include_router(custody_router, dependencies=[Depends(require_user)])
api_v1_router.include_router(investigation_router)
