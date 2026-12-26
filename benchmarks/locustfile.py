import os

from locust import FastHttpUser, constant, task


class User(FastHttpUser):  # the faster of Locust's two clients
    host = "http://127.0.0.1:9100"
    wait_time = constant(0)

    @task
    def get(self):
        self.client.get("/" + os.environ["SCENARIO"])
