"""Collects every route module into one router that main.py mounts.

Adding a new endpoint group means writing one file under routes/ and adding a
single include_router line here — main.py never has to change.
"""
from fastapi import APIRouter

from app.api.routes import (
    coach,
    food,
    health,
    journal,
    lessons,
    mantras,
    meals,
    profile,
    questions,
    shopping,
    today,
    voice,
)

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(coach.router)
api_router.include_router(voice.router)
api_router.include_router(journal.router)
api_router.include_router(profile.router)
api_router.include_router(mantras.router)
api_router.include_router(meals.router)
api_router.include_router(questions.router)
api_router.include_router(today.router)
api_router.include_router(shopping.router)
api_router.include_router(food.router)
api_router.include_router(lessons.router)
