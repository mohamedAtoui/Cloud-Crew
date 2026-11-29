"""Cloud Storage list prices for europe-west2 (London).

Fetched from https://cloud.google.com/storage/pricing on 2026-09-01. The at-rest
figures are region-exact for London; retrieval fees, operation charges and minimum
durations are published by Google as global (non-regional) values.

Google bills per **gibibyte**, not per decimal GB, and quotes in USD -- if you pay in
another currency the per-SKU rate in your currency applies, which is not a plain FX
conversion. Both facts are surfaced in the game rather than rounded away.

These are stable (last changes took effect in 2022 and 2023) but not guaranteed. The
Cloud Billing Catalog API can serve them live from an API key if this ever needs to
stop being a snapshot.
"""

PRICES_AS_OF = "2026-09-01"
PRICES_SOURCE = "cloud.google.com/storage/pricing"
CURRENCY = "USD"

# storage: USD per GiB per month. retrieval: USD per GiB read. min_months: the
# minimum storage duration you are billed for even if you delete sooner.
CLASSES = {
    "STANDARD": {"storage": 0.023, "retrieval": 0.0, "min_months": 0, "class_b_per_1k": 0.0004},
    "COLDLINE": {"storage": 0.007, "retrieval": 0.02, "min_months": 3, "class_b_per_1k": 0.01},
    "ARCHIVE": {"storage": 0.0025, "retrieval": 0.05, "min_months": 12, "class_b_per_1k": 0.05},
}

SHELVES = list(CLASSES)


def monthly_reads_cost(size_gib: float, reads_per_month: float, shelf: str) -> float:
    return size_gib * reads_per_month * CLASSES[shelf]["retrieval"]


def cost_of(size_gib: float, reads_per_month: float, keep_months: float, shelf: str) -> float:
    """Total cost of parking one crate on one shelf for its whole life.

    The minimum storage duration is the trap worth teaching: put something on Archive
    for two months and Google still bills you for twelve.
    """
    spec = CLASSES[shelf]
    billed_months = max(keep_months, spec["min_months"])
    storage = size_gib * spec["storage"] * billed_months
    retrieval = monthly_reads_cost(size_gib, reads_per_month, shelf) * keep_months
    return round(storage + retrieval, 2)


def cheapest(size_gib: float, reads_per_month: float, keep_months: float) -> tuple[str, float]:
    costs = {s: cost_of(size_gib, reads_per_month, keep_months, s) for s in SHELVES}
    best = min(costs, key=costs.get)
    return best, costs[best]
