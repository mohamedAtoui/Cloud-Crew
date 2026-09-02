"""Scoring, in one place.

Correctness is most of the score; real measured latency is the bonus. You cannot
game the latency bonus by guessing -- a wrong answer scores zero no matter how fast
the API answered.
"""

MAX_LATENCY_BONUS = 50
BONUS_FLOOR_MS = 1000  # at or above this, the speed bonus is zero


def task_score(correct: bool, latency_ms: int) -> int:
    if not correct:
        return 0
    bonus = MAX_LATENCY_BONUS * (1 - latency_ms / BONUS_FLOOR_MS)
    return 100 + round(max(0.0, bonus))


def reactor_score(max_instances: int) -> int:
    """20 points per distinct container instance the player actually summoned."""
    return min(100, 20 * max_instances)
