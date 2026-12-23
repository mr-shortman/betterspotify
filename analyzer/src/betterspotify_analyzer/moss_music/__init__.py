"""The code of MOSS-Music, unchanged except for its imports:
https://github.com/OpenMOSS/MOSS-Music/tree/fb6f00169c3b6d469c8c22720df949e047aad1e5
(Apache License 2.0 according to its README, see LICENSE).

The copy next to the weights on Hugging Face computes something else: it sends a song through the encoder as a
whole instead of in windows of four seconds, for which the model was trained."""
