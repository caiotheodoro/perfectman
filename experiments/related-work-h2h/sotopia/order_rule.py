"""Pure turn-order helpers used by tests before the pinned SOTOPIA environment is installed.

These helpers do not claim to be SOTOPIA. The registered comparator must use masks generated
by the installed sotopia==0.1.5 package; if offline construction is impossible, a dated
pre-tag decision is required before any copied rule may stand in for it.
"""

def round_robin_mask(agent_count, turns, start=0):
    """One agent per turn, cycling in list order."""
    return [[(turn + start) % agent_count == index for index in range(agent_count)] for turn in range(turns)]


def seeded_random_mask(agent_count, turns, rand):
    """One uniformly drawn agent per turn. `rand` is a zero-arg function returning [0, 1)."""
    masks = []
    for _ in range(turns):
        chosen = int(rand() * agent_count)
        masks.append([chosen == index for index in range(agent_count)])
    return masks
