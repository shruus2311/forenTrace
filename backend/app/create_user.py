import argparse
import getpass
from app.auth import create_user

parser = argparse.ArgumentParser(description="Provision a ForenTrace investigator account")
parser.add_argument("username")
parser.add_argument("--role", choices=["investigator", "admin"], default="investigator")
args = parser.parse_args()
password = getpass.getpass("Password (at least 12 characters): ")
if password != getpass.getpass("Repeat password: "):
    raise SystemExit("Passwords do not match")
create_user(args.username, password, args.role)
print("Investigator account created.")
