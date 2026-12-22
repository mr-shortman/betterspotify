"""Playback devices, speakers and bridges."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Path, Request
from pydantic import BaseModel, field_validator, model_validator
from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session, selectinload

from betterspotify.api.player import TargetOut, get_player
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import publish_changed
from betterspotify.models import Bridge, Output, User, UserOutput, utcnow
from betterspotify.player import PlayerHub
from betterspotify.schemas import ApiModel, UtcDateTime
from betterspotify.security import create_bridge, current_user

router = APIRouter(prefix="/api", tags=["devices"])
MAX_ID = 2**63 - 1


class DeviceOut(TargetOut):
    online: bool
    active: bool
    is_group: bool
    # Only for a browser or app that is not reachable; its `id` is the `device_id`.
    last_seen_at: str | None
    # Whether it can be a speaker of a party.
    party: bool


class BridgeRefOut(ApiModel):
    id: int
    name: str


class OutputOut(BaseModel):
    id: int
    bridge: BridgeRefOut
    kind: Literal["local", "cast", "sonos", "dlna", "snapcast"]
    name: str
    model: str | None
    is_group: bool
    online: bool
    added: bool


class BridgeOut(BaseModel):
    id: int
    name: str
    shared: bool
    online: bool
    last_seen_at: UtcDateTime | None
    created_at: UtcDateTime


class BridgeCreatedOut(BridgeOut):
    token: str


def _bridge_name(value: str) -> str:
    stripped = value.strip()
    if not 1 <= len(stripped) <= 50:
        raise ValueError("Bridge name must be 1-50 characters")
    return stripped


class BridgeIn(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return _bridge_name(value)


class BridgePatch(BaseModel):
    name: str | None = None
    shared: bool | None = None

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str | None) -> str | None:
        return _bridge_name(value) if value is not None else None

    @model_validator(mode="after")
    def _no_nulls(self) -> BridgePatch:
        for name in self.model_fields_set:
            if getattr(self, name) is None:
                raise ValueError(f"{name} must not be null")
        return self


def _bridge_fields(bridge: Bridge, player: PlayerHub) -> dict[str, Any]:
    return {
        "id": bridge.id,
        "name": bridge.name,
        "shared": bridge.shared,
        "online": player.outputs.bridge_online(bridge.id),
        "last_seen_at": bridge.last_seen_at,
        "created_at": bridge.created_at,
    }


def _own_bridge(db: Session, user: User, bridge_id: int) -> Bridge:
    bridge = db.get(Bridge, bridge_id)
    if bridge is None or bridge.owner_id != user.id:
        raise AppError(404, "bridge_not_found", "Bridge not found")
    return bridge


@router.get("/devices", response_model=list[DeviceOut])
def list_devices(user: User = Depends(current_user), player: PlayerHub = Depends(get_player)) -> Any:
    """Browsers and apps, online ones first, and all outputs the user added."""
    return player.devices(user.id)


@router.delete("/devices/{device_id}", status_code=204)
def delete_device(
    device_id: str, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> None:
    """Forget a browser or app that is offline."""
    player.forget_device(user.id, device_id)


@router.get("/outputs", response_model=list[OutputOut])
def list_outputs(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    player: PlayerHub = Depends(get_player),
) -> list[OutputOut]:
    """Every output the user may add: those of own bridges and of bridges shared with everyone."""
    rows = db.scalars(
        select(Output)
        .join(Output.bridge)
        .where(or_(Bridge.owner_id == user.id, Bridge.shared.is_(True)))
        .options(selectinload(Output.bridge))
        .order_by(Bridge.name.collate("NOCASE"), Bridge.id, Output.name.collate("NOCASE"), Output.id)
    ).all()
    added = set(db.scalars(select(UserOutput.output_id).where(UserOutput.user_id == user.id)))
    return [
        OutputOut(
            id=row.id,
            bridge=BridgeRefOut.model_validate(row.bridge),
            kind=row.kind,
            name=row.name,
            model=row.model,
            is_group=row.is_group,
            online=player.outputs.is_online(row.id),
            added=row.id in added,
        )
        for row in rows
    ]


@router.put("/outputs/{output_id}/added", status_code=204)
def add_output(
    request: Request,
    output_id: int = Path(..., ge=0, le=MAX_ID),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> None:
    output = db.get(Output, output_id)
    if output is None or not (output.bridge.shared or output.bridge.owner_id == user.id):
        raise AppError(404, "output_not_found", "Output not found")
    if db.get(UserOutput, (user.id, output_id)) is None:
        db.add(UserOutput(user_id=user.id, output_id=output_id, created_at=utcnow()))
        db.commit()
    publish_changed(request, "devices", user.id)


@router.delete("/outputs/{output_id}/added", status_code=204)
def remove_output(
    request: Request,
    output_id: int = Path(..., ge=0, le=MAX_ID),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    player: PlayerHub = Depends(get_player),
) -> None:
    if db.get(Output, output_id) is None:
        raise AppError(404, "output_not_found", "Output not found")
    row = db.get(UserOutput, (user.id, output_id))
    if row is not None:
        db.delete(row)
        db.commit()
        player.outputs.removed_from_account(user.id, output_id)
    publish_changed(request, "devices", user.id)


@router.get("/bridges", response_model=list[BridgeOut])
def list_bridges(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    player: PlayerHub = Depends(get_player),
) -> list[BridgeOut]:
    rows = db.scalars(select(Bridge).where(Bridge.owner_id == user.id).order_by(Bridge.id)).all()
    return [BridgeOut(**_bridge_fields(row, player)) for row in rows]


@router.post("/bridges", status_code=201, response_model=BridgeCreatedOut)
def add_bridge(
    body: BridgeIn,
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    player: PlayerHub = Depends(get_player),
) -> BridgeCreatedOut:
    bridge, token = create_bridge(db, request.app.state.settings, user, body.name)
    return BridgeCreatedOut(**_bridge_fields(bridge, player), token=token)


@router.patch("/bridges/{bridge_id}", response_model=BridgeOut)
def update_bridge(
    body: BridgePatch,
    request: Request,
    bridge_id: int = Path(..., ge=0, le=MAX_ID),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    player: PlayerHub = Depends(get_player),
) -> BridgeOut:
    bridge = _own_bridge(db, user, bridge_id)
    if body.name is not None:
        bridge.name = body.name
    removed: list[tuple[int, int]] = []
    if body.shared is not None:
        bridge.shared = body.shared
        if not body.shared:
            others = (
                UserOutput.output_id.in_(select(Output.id).where(Output.bridge_id == bridge_id)),
                UserOutput.user_id != user.id,
            )
            removed = [(r.user_id, r.output_id) for r in db.scalars(select(UserOutput).where(*others))]
            db.execute(delete(UserOutput).where(*others))
    db.commit()
    for other_id, output_id in removed:
        player.outputs.removed_from_account(other_id, output_id)
    publish_changed(request, "devices")
    return BridgeOut(**_bridge_fields(bridge, player))


@router.delete("/bridges/{bridge_id}", status_code=204)
def delete_bridge(
    bridge_id: int = Path(..., ge=0, le=MAX_ID),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    player: PlayerHub = Depends(get_player),
) -> None:
    db.delete(_own_bridge(db, user, bridge_id))
    db.commit()
    player.outputs.bridges_deleted()
