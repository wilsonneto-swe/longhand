import os
from dataclasses import dataclass


@dataclass
class Greeter:
    """Says hello."""
    name: str
    times: int = 2

    def greet(self) -> str:
        # Build the greeting
        message = f"Hello, {self.name}!"
        return "\n".join([message] * self.times)


def main():
    user = os.environ.get("USER", "world")
    if user is not None:
        print(Greeter(user).greet())
    for i in range(3):
        print(i * 3.14, True, None)


if __name__ == "__main__":
    main()
