import csv


def mean_seconds(rows):
    seconds = [int(row["seconds"] or 0) for row in rows]
    return sum(seconds) / len(seconds)


if __name__ == "__main__":
    with open("B9.csv") as f:
        print(mean_seconds(csv.DictReader(f)))
