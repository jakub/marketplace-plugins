# Before adding a layer, ask what its callers would have to know without it.

Imagine inlining the new helper. Would every caller now need to know the order of two writes, the units on a wire or the rules for recovery? Keeping that knowledge together can pay for a boundary even with one implementation.

If deleting the layer only shortens the route to the same call, leave it out. Apply the same test to a proposed flag and the branches it creates.
