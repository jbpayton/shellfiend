# The two optional speech servers of Shellfiend in one image: speech to text (Parakeet) and text to speech (Kokoro).
# Both run on the CPU. The models are not in the image: each server downloads its model into /models at its first start.
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir 'onnx-asr[cpu,hub]==0.12.0' 'kokoro-onnx==0.6.1'
WORKDIR /speech
COPY speech_to_text_server.py text_to_speech_server.py ./
ENV SPEECH_MODELS=/models HOST=127.0.0.1 HOME=/models PYTHONUNBUFFERED=1
CMD ["python", "speech_to_text_server.py"]
