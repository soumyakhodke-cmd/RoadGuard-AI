"""The loaded predictor rejects overlapping inference without queueing frames."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event

import numpy as np
import pytest

from app.services.inference_service import ImageInferenceError, InferenceBusyError, RoadDamageModel


def test_model_accepts_one_inference_at_a_time(tmp_path) -> None:
    entered = Event()
    release = Event()

    class BlockingPredictor:
        def predict(self, **_kwargs):
            entered.set()
            release.wait(timeout=5)
            raise RuntimeError("end test without generating a detection")

    service = RoadDamageModel(model_path=tmp_path / "checkpoint.pt")
    service.model = BlockingPredictor()
    image = np.zeros((8, 8, 3), dtype=np.uint8)
    with ThreadPoolExecutor(max_workers=1) as pool:
        first = pool.submit(service.predict, image)
        assert entered.wait(timeout=2)
        with pytest.raises(InferenceBusyError):
            service.predict(image)
        release.set()
        with pytest.raises(ImageInferenceError):
            first.result(timeout=2)
