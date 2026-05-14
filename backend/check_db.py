import sqlite3
import os

def check_columns(db_path, label):
    if not os.path.exists(db_path):
        print(f"File not found: {label}")
        return
    
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()
    try:
        cursor.execute("PRAGMA table_info(messages)")
        columns = [row[1] for row in cursor.fetchall()]
        print(f"Columns in {label}: {columns}")
    except Exception as e:
        print(f"Error checking {label}: {e}")
    finally:
        conn.close()

if __name__ == "__main__":
    check_columns(r"c:\Users\maty\OneDrive - Vyšší odborná škola a Střední škola Boskovice, příspěvková organizace\cognix\backend\database\cognix.db", "LONG_PATH")
    check_columns(r"C:\onedrive\cognix\backend\database\cognix.db", "SHORT_PATH")
    check_columns(r"C:\onedrive\cognix\backend\database\cognix-maty-nb.db", "NB_PATH")
