using System;
using System.Collections.Generic;

namespace Longhand.Sample
{
    /// <summary>Entry point.</summary>
    public class Program
    {
        private readonly List<string> _items = new List<string>();

        public string Name { get; set; } = "sample";

        public static void Main(string[] args)
        {
            var program = new Program();
            program.Add("hello");
            Console.WriteLine($"Items: {program.Count()}");
            if (args.Length > 0 && args[0] != null)
            {
                Console.WriteLine(@"verbatim \ string");
            }
        }

        public void Add(string item) => _items.Add(item);

        public int Count()
        {
            return _items.Count; // 42
        }
    }
}

class 