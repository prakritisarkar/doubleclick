function saveData() {
  var sname = document.getElementById("name").value;
  var sdate = document.getElementById("date").value;
  var sbox = document.getElementById("subjects");
  
  var cs = "";


  for (var i = 0; i < sbox.options.length; i++) {
    if (sbox.options[i].selected == true) {
      cs = cs + sbox.options[i].value + ", ";
    }
  }

  
  if (sname == "" || sdate == "" || cs == "") {
    alert("Please fill all details!");
    return;
  }

  alert("Data Saved!");


  document.getElementById("result").innerHTML = 
    "<b>Result </b><br>" + 
    "Name: " + sname + "<br>" + 
    "Date: " + sdate + "<br>" + 
    "Subjects: " + cs;
}