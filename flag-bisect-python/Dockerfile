# Runs the flag-bisect-py command-line tool in a container.
FROM python:3.12-slim

WORKDIR /app

COPY pyproject.toml README.md ./
COPY src ./src
RUN pip install --no-cache-dir .

COPY examples ./examples

ENTRYPOINT ["flag-bisect-py"]
CMD ["--help"]
